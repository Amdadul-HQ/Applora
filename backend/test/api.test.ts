import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { pool } from "../src/db/index.js";
import { mailQueue, redis } from "../src/queues.js";
import { performSend, sweepStuckApplications } from "../src/services/applications.js";

let app: FastifyInstance;
const H = { "x-requested-with": "Applora" };

// Each test sign-up comes from its own client address, as real sign-ups do, so the per-address limit doesn't trip.
let clientNo = 0;
const client = () => ({ "x-forwarded-for": `198.51.100.${++clientNo}` });

async function signUp(email: string, { verified = true } = {}) {
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/register",
    headers: { ...H, ...client() },
    payload: { name: "Test User", email, password: "correct-horse-42" },
  });
  expect(res.statusCode).toBe(201);
  // Most tests skip the emailed confirmation link; the verification tests below use it for real.
  if (verified) await pool.query("update users set email_verified_at = now() where email = $1", [email]);
  const cookie = res.cookies.find((c) => c.name === "ap_session")!;
  return { cookie: `ap_session=${cookie.value}` };
}

function call(cookie: string, method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: unknown) {
  return app.inject({ method, url, headers: { ...H, cookie }, payload: payload as never });
}

function multipart(fields: Record<string, string>, file: { name: string; type: string; data: Buffer }) {
  const boundary = "----apploratest";
  const parts: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  }
  parts.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: ${file.type}\r\n\r\n`,
    ),
  );
  parts.push(file.data, Buffer.from(`\r\n--${boundary}--\r\n`));
  return { body: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}

beforeAll(async () => {
  await redis.flushdb();
  app = await buildApp();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  redis.disconnect();
});

describe("auth", () => {
  it("rejects state changes without the CSRF header", async () => {
    const res = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "a@b.co", password: "x" } });
    expect(res.statusCode).toBe(403);
  });
  it("registers, reads the profile and blocks duplicates", async () => {
    const { cookie } = await signUp("first@test.dev");
    const me = await call(cookie, "GET", "/api/me");
    expect(me.json().user.plan).toBe("free");
    const dupe = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      headers: H,
      payload: { name: "X", email: "first@test.dev", password: "correct-horse-42" },
    });
    expect(dupe.statusCode).toBe(409);
  });
  it("rejects a wrong password", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: H,
      payload: { email: "first@test.dev", password: "wrong-password" },
    });
    expect(res.statusCode).toBe(401);
  });
  it("needs a session for private routes", async () => {
    expect((await app.inject({ method: "GET", url: "/api/jobs" })).statusCode).toBe(401);
  });
});

describe("job flow", () => {
  let cookie: string;
  let roleId: string;
  let userJobId: string;

  beforeAll(async () => {
    ({ cookie } = await signUp("flow@test.dev"));
  });

  it("creates a role and enforces the Free plan role limit", async () => {
    const res = await call(cookie, "POST", "/api/roles", { title: "Frontend Developer", keywords: ["react"], location: "Dhaka" });
    expect(res.statusCode).toBe(201);
    roleId = res.json().role.id;
    expect((await call(cookie, "POST", "/api/roles", { title: "Designer" })).statusCode).toBe(201);
    const third = await call(cookie, "POST", "/api/roles", { title: "Writer" });
    expect(third.statusCode).toBe(402);
    expect(third.json().error.code).toBe("plan_limit");
  });

  it("reports when no search provider is configured", async () => {
    const res = await call(cookie, "POST", `/api/roles/${roleId}/search`);
    expect(res.statusCode).toBe(503);
  });

  it("uploads a CV and rejects files that aren't CVs", async () => {
    const ok = multipart(
      { label: "Main CV", roleIds: JSON.stringify([roleId]) },
      { name: "cv.txt", type: "text/plain", data: Buffer.from("React TypeScript developer with five years of experience.") },
    );
    const res = await app.inject({
      method: "POST",
      url: "/api/resumes",
      headers: { ...H, cookie, "content-type": ok.contentType },
      payload: ok.body,
    });
    expect(res.statusCode).toBe(201);
    const bad = multipart({}, { name: "cv.pdf", type: "application/pdf", data: Buffer.from("not really a pdf") });
    const res2 = await app.inject({
      method: "POST",
      url: "/api/resumes",
      headers: { ...H, cookie, "content-type": bad.contentType },
      payload: bad.body,
    });
    expect(res2.statusCode).toBe(400);
  });

  it("imports a pasted post and scores it", async () => {
    const parsed = await call(cookie, "POST", "/api/jobs/import/parse", {
      text: "We're hiring a React Developer!\nSalary 60,000-80,000 BDT per month. Send CV to jobs@acme.test",
    });
    expect(parsed.json().job.applyEmail).toBe("jobs@acme.test");
    const res = await call(cookie, "POST", "/api/jobs/import", {
      roleId,
      title: "React Developer",
      company: "Acme",
      description: "React and TypeScript. Send CV to jobs@acme.test",
      salaryText: "60,000-80,000 BDT per month",
    });
    expect(res.statusCode).toBe(201);
    userJobId = res.json().id;
    const list = await call(cookie, "GET", "/api/jobs?hasEmail=true");
    const row = list.json().items[0];
    expect(row.job.applyEmail).toBe("jobs@acme.test");
    expect(row.job.salaryCurrency).toBe("BDT");
    expect(row.matchScore).toBeGreaterThan(40);
  });

  it("gates Pro features on the Free plan", async () => {
    expect((await call(cookie, "POST", "/api/auto-apply", {})).statusCode).toBe(402);
  });

  it("drafts, sends through the demo mailbox and blocks a second application", async () => {
    expect((await call(cookie, "POST", "/api/applications", { userJobId })).statusCode).toBe(400); // no mailbox yet
    expect((await call(cookie, "POST", "/api/mail-accounts/demo")).statusCode).toBe(201);
    const draft = await call(cookie, "POST", "/api/applications", { userJobId });
    expect(draft.statusCode).toBe(201);
    const app1 = draft.json().application;
    expect(app1.toEmail).toBe("jobs@acme.test");
    expect(app1.body).toContain("Test User");
    expect((await call(cookie, "POST", "/api/applications", { userJobId })).statusCode).toBe(409);

    const sent = await call(cookie, "POST", "/api/applications/send", { ids: [app1.id] });
    expect(sent.json().queued).toBe(1);
    // Run the worker step directly. It needs the local mail catcher (Mailpit) on port 1025.
    const result = await performSend(app1.id, true);
    expect(result).toEqual({ sent: true });
    const after = await call(cookie, "GET", "/api/applications?status=sent");
    expect(after.json().items).toHaveLength(1);
    // Sending again is a no-op.
    expect(await performSend(app1.id, true)).toEqual({ skipped: true });
  });

  it("keeps users' data apart", async () => {
    const other = await signUp("other@test.dev");
    expect((await call(other.cookie, "GET", `/api/jobs/${userJobId}`)).statusCode).toBe(404);
    expect((await call(other.cookie, "DELETE", `/api/roles/${roleId}`)).statusCode).toBe(404);
  });

  it("upgrades in billing test mode and unlocks auto-apply", async () => {
    const up = await call(cookie, "POST", "/api/billing/checkout");
    expect(up.json().devMode).toBe(true);
    expect((await call(cookie, "GET", "/api/me")).json().user.plan).toBe("pro");
  });
});

describe("oauth", () => {
  it("sends signed-out users to login", async () => {
    const res = await app.inject({ method: "GET", url: "/api/oauth/google/start" });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toContain("/login");
  });

  it("builds a Google consent URL with PKCE and send-only scope", async () => {
    const { cookie } = await signUp("oauth@test.dev");
    const res = await call(cookie, "GET", "/api/oauth/google/start");
    const url = new URL(res.headers.location as string);
    expect(url.host).toBe("accounts.google.com");
    expect(url.searchParams.get("client_id")).toBe("test-google-client");
    expect(url.searchParams.get("scope")).toContain("gmail.send");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("redirect_uri")).toBe("http://localhost:3000/api/oauth/google/callback");
    // A forged state is rejected.
    const cb = await call(cookie, "GET", "/api/oauth/google/callback?code=abc&state=forged");
    expect(cb.headers.location).toContain("error=connection_failed");
  });

  it("reports providers that aren't configured", async () => {
    const { cookie } = await signUp("oauth2@test.dev");
    const res = await call(cookie, "GET", "/api/oauth/linkedin/start");
    expect(decodeURIComponent(res.headers.location as string)).toContain("LinkedIn isn't set up yet");
  });
});

describe("password reset", () => {
  it("resets a password with the emailed link", async () => {
    await signUp("reset@test.dev");
    const res = await app.inject({ method: "POST", url: "/api/auth/forgot", headers: H, payload: { email: "reset@test.dev" } });
    expect(res.json()).toEqual({ ok: true });
    // Unknown emails get the same answer.
    const unknown = await app.inject({ method: "POST", url: "/api/auth/forgot", headers: H, payload: { email: "nobody@test.dev" } });
    expect(unknown.json()).toEqual({ ok: true });

    // Read the link from Mailpit.
    let link: string | undefined;
    for (let i = 0; i < 20 && !link; i++) {
      await new Promise((r) => setTimeout(r, 150));
      const list = (await (await fetch("http://localhost:8025/api/v1/search?query=to:reset@test.dev")).json()) as {
        messages: { ID: string }[];
      };
      if (list.messages[0]) {
        const msg = (await (await fetch(`http://localhost:8025/api/v1/message/${list.messages[0].ID}`)).json()) as { Text: string };
        link = /reset-password\?token=([\w-]+)/.exec(msg.Text)?.[1];
      }
    }
    expect(link).toBeTruthy();
    const ok = await app.inject({
      method: "POST",
      url: "/api/auth/reset",
      headers: H,
      payload: { token: link, password: "brand-new-pass" },
    });
    expect(ok.statusCode).toBe(200);
    const again = await app.inject({
      method: "POST",
      url: "/api/auth/reset",
      headers: H,
      payload: { token: link, password: "another-pass1" },
    });
    expect(again.statusCode).toBe(400);
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: H,
      payload: { email: "reset@test.dev", password: "brand-new-pass" },
    });
    expect(login.statusCode).toBe(200);
  });
});

describe("updates and sending edge cases", () => {
  let cookie: string;
  let roleId: string;
  let resumeId: string;

  async function uploadCv(label: string) {
    const f = multipart(
      { label, roleIds: JSON.stringify([roleId]) },
      { name: "cv.txt", type: "text/plain", data: Buffer.from("QA engineer with Selenium and Cypress experience.") },
    );
    const res = await app.inject({
      method: "POST",
      url: "/api/resumes",
      headers: { ...H, cookie, "content-type": f.contentType },
      payload: f.body,
    });
    expect(res.statusCode).toBe(201);
    return res.json().resume.id as string;
  }

  async function draftFor(company: string) {
    const imp = await call(cookie, "POST", "/api/jobs/import", {
      roleId,
      title: "QA Engineer",
      company,
      description: `Selenium and Cypress. Send CV to jobs@${company.toLowerCase()}.test`,
    });
    expect(imp.statusCode).toBe(201);
    const d = await call(cookie, "POST", "/api/applications", { userJobId: imp.json().id, useAi: false });
    expect(d.statusCode).toBe(201);
    return d.json().application as { id: string };
  }

  const mailJobsFor = async (applicationId: string) =>
    (await mailQueue.getJobs(["waiting", "delayed", "prioritized"])).filter((j) => j?.data.applicationId === applicationId).length;

  beforeAll(async () => {
    ({ cookie } = await signUp("edge@test.dev"));
    await call(cookie, "POST", "/api/billing/checkout"); // Pro in billing test mode
    const role = await call(cookie, "POST", "/api/roles", {
      title: "QA Engineer",
      keywords: ["selenium", "cypress"],
      country: "bd",
      remoteOnly: true,
      salaryCurrency: "BDT",
      minSalary: 50000,
    });
    roleId = role.json().role.id;
    resumeId = await uploadCv("QA CV");
    expect((await call(cookie, "POST", "/api/mail-accounts/demo")).statusCode).toBe(201);
  });

  it("pausing a role keeps its other settings", async () => {
    const res = await call(cookie, "PATCH", `/api/roles/${roleId}`, { active: false });
    expect(res.statusCode).toBe(200);
    const role = res.json().role;
    expect(role).toMatchObject({
      active: false,
      keywords: ["selenium", "cypress"],
      country: "bd",
      remoteOnly: true,
      salaryCurrency: "BDT",
      minSalary: 50000,
    });
    expect((await call(cookie, "PATCH", `/api/roles/${roleId}`, {})).json().role.keywords).toEqual(["selenium", "cypress"]);
    await call(cookie, "PATCH", `/api/roles/${roleId}`, { active: true });
  });

  it("pausing or toggling an auto-apply rule keeps its other settings", async () => {
    const mailbox = (await call(cookie, "GET", "/api/connections")).json().mailAccounts[0];
    const created = await call(cookie, "POST", "/api/auto-apply", {
      roleId,
      resumeId,
      mailAccountId: mailbox.id,
      minMatchScore: 40,
      dailyLimit: 3,
      requireApproval: false,
      useAi: false,
    });
    expect(created.statusCode).toBe(201);
    const id = created.json().rule.id;
    const paused = (await call(cookie, "PATCH", `/api/auto-apply/${id}`, { active: false })).json().rule;
    expect(paused).toMatchObject({ active: false, minMatchScore: 40, dailyLimit: 3, requireApproval: false, useAi: false });
    const toggled = (await call(cookie, "PATCH", `/api/auto-apply/${id}`, { requireApproval: true })).json().rule;
    expect(toggled).toMatchObject({ active: false, minMatchScore: 40, dailyLimit: 3, requireApproval: true });
    await call(cookie, "DELETE", `/api/auto-apply/${id}`);
  });

  it("a failed application can be sent again", async () => {
    const a = await draftFor("Retry");
    expect((await call(cookie, "POST", "/api/applications/send", { ids: [a.id] })).json().queued).toBe(1);
    await pool.query("update applications set status = 'failed', error = 'Mailbox rejected the login' where id = $1", [a.id]);
    expect((await call(cookie, "POST", "/api/applications/send", { ids: [a.id] })).json().queued).toBe(1);
    expect(await mailJobsFor(a.id)).toBe(2); // the resend is a new queue job, not a dropped duplicate
    expect(await performSend(a.id, true)).toEqual({ sent: true });
  });

  it("won't send an application whose CV was deleted", async () => {
    const spare = await uploadCv("Old CV");
    const imp = await call(cookie, "POST", "/api/jobs/import", {
      roleId,
      title: "QA Lead",
      company: "NoCv",
      description: "Cypress. Send CV to jobs@nocv.test",
    });
    const a = (await call(cookie, "POST", "/api/applications", { userJobId: imp.json().id, resumeId: spare, useAi: false })).json()
      .application;
    expect((await call(cookie, "DELETE", `/api/resumes/${spare}`)).statusCode).toBe(200);
    const res = await call(cookie, "POST", "/api/applications/send", { ids: [a.id] });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain("no CV attached");
    // A row queued before the CV was deleted fails cleanly in the worker instead of going out without it.
    await pool.query("update applications set status = 'queued' where id = $1", [a.id]);
    const result = await performSend(a.id, false);
    expect(result).toMatchObject({ failed: true });
    // Picking a CV makes it sendable again.
    expect((await call(cookie, "PATCH", `/api/applications/${a.id}`, { resumeId })).statusCode).toBe(200);
    expect((await call(cookie, "POST", "/api/applications/send", { ids: [a.id] })).json().queued).toBe(1);
  });

  it("repairs sends left stuck by a crash or a lost queue job", async () => {
    const stuck = await draftFor("Stuck");
    const lost = await draftFor("Lost");
    await mailQueue.drain(true);
    await pool.query("update applications set status = 'sending', updated_at = now() - interval '1 hour' where id = $1", [stuck.id]);
    await pool.query("update applications set status = 'queued', updated_at = now() - interval '1 hour' where id = $1", [lost.id]);
    const swept = await sweepStuckApplications();
    expect(swept).toMatchObject({ interrupted: 1, requeued: 1 });
    const { rows } = await pool.query("select id, status, error from applications where id = any($1)", [[stuck.id, lost.id]]);
    type Row = { id: string; status: string; error: string | null };
    const byId: Record<string, Row> = Object.fromEntries((rows as Row[]).map((r) => [r.id, r]));
    expect(byId[stuck.id]!.status).toBe("failed");
    expect(byId[stuck.id]!.error).toContain("Sent folder");
    expect(byId[lost.id]!.status).toBe("queued");
    expect(await mailJobsFor(lost.id)).toBe(1);
    // A queued row whose job is still waiting is left alone.
    expect(await sweepStuckApplications()).toMatchObject({ requeued: 0 });
  });

  it("treats an empty application update as a no-op", async () => {
    const a = await draftFor("Empty");
    expect((await call(cookie, "PATCH", `/api/applications/${a.id}`, {})).statusCode).toBe(200);
  });
});

describe("account security", () => {
  const login = (email: string, password: string, ip: string) =>
    app.inject({ method: "POST", url: "/api/auth/login", headers: { ...H, "x-forwarded-for": ip }, payload: { email, password } });

  async function mailpitLink(to: string, path: string) {
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 150));
      const list = (await (await fetch(`http://localhost:8025/api/v1/search?query=to:${to}`)).json()) as { messages: { ID: string }[] };
      for (const m of list.messages) {
        const msg = (await (await fetch(`http://localhost:8025/api/v1/message/${m.ID}`)).json()) as { Text: string };
        const token = new RegExp(`${path}\\?token=([\\w-]+)`).exec(msg.Text)?.[1];
        if (token) return token;
      }
    }
    return undefined;
  }

  it("locks an account after repeated wrong passwords, whatever address they come from", async () => {
    await signUp("lockout@test.dev");
    for (let i = 0; i < 10; i++) expect((await login("lockout@test.dev", "wrong-password", `203.0.113.${i}`)).statusCode).toBe(401);
    const locked = await login("lockout@test.dev", "correct-horse-42", "203.0.113.99");
    expect(locked.statusCode).toBe(429);
    expect(locked.json().error.message).toContain("reset your password");
  });

  it("rejects weak passwords and names with line breaks", async () => {
    const weak = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      headers: { ...H, ...client() },
      payload: { name: "A", email: "weak@test.dev", password: "password123" },
    });
    expect(weak.statusCode).toBe(400);
    const name = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      headers: { ...H, ...client() },
      payload: { name: "A\nClick evil.test", email: "nl@test.dev", password: "correct-horse-42" },
    });
    expect(name.statusCode).toBe(400);
  });

  it("keeps the plan limit when requests arrive at the same time", async () => {
    const { cookie } = await signUp("race@test.dev");
    const results = await Promise.all([1, 2, 3, 4, 5].map((i) => call(cookie, "POST", "/api/roles", { title: `Role ${i}` })));
    expect(results.filter((r) => r.statusCode === 201)).toHaveLength(2); // Free allows 2
    expect((await call(cookie, "GET", "/api/roles")).json().items).toHaveLength(2);
  });

  it("needs a confirmed email to connect a mailbox or save a key, and confirms only for the signed-in owner", async () => {
    const { cookie } = await signUp("verify@test.dev", { verified: false });
    expect((await call(cookie, "GET", "/api/me")).json().user.emailVerified).toBe(false);
    const blocked = await call(cookie, "POST", "/api/mail-accounts/demo");
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error.code).toBe("email_unverified");
    expect(
      (await app.inject({ method: "PUT", url: "/api/keys/serpapi", headers: { ...H, cookie }, payload: { apiKey: "abcdefghijk" } }))
        .statusCode,
    ).toBe(403);

    const token = await mailpitLink("verify@test.dev", "verify-email");
    expect(token).toBeTruthy();
    // Someone else's session can't use the link, and neither can a signed-out visitor.
    const stranger = await signUp("stranger@test.dev", { verified: false });
    expect((await call(stranger.cookie, "POST", "/api/auth/verify-email", { token })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/api/auth/verify-email", headers: H, payload: { token } })).statusCode).toBe(401);

    expect((await call(cookie, "POST", "/api/auth/verify-email", { token })).statusCode).toBe(200);
    expect((await call(cookie, "GET", "/api/me")).json().user.emailVerified).toBe(true);
    expect((await call(cookie, "POST", "/api/mail-accounts/demo")).statusCode).toBe(201);
  });

  it("makes older reset links stop working when a new one is sent", async () => {
    await signUp("tworesets@test.dev");
    const forgot = () => app.inject({ method: "POST", url: "/api/auth/forgot", headers: H, payload: { email: "tworesets@test.dev" } });
    await forgot();
    const first = await mailpitLink("tworesets@test.dev", "reset-password");
    await redis.del("forgot:tworesets@test.dev"); // skip the 2-minute wait between emails
    await forgot();
    await new Promise((r) => setTimeout(r, 300));
    const { rows } = await pool.query(
      "select count(*)::int as n from password_resets r join users u on u.id = r.user_id where u.email = $1",
      ["tworesets@test.dev"],
    );
    expect(rows[0].n).toBe(1);
    expect(
      (await app.inject({ method: "POST", url: "/api/auth/reset", headers: H, payload: { token: first, password: "brand-new-pass-9" } }))
        .statusCode,
    ).toBe(400);
  });

  it("refuses javascript: and other non-web links on imported jobs", async () => {
    const { cookie } = await signUp("links@test.dev");
    const role = (await call(cookie, "POST", "/api/roles", { title: "Writer" })).json().role.id;
    const res = await call(cookie, "POST", "/api/jobs/import", {
      roleId: role,
      title: "Writer",
      company: "Acme",
      applyUrl: "javascript:alert(document.cookie)",
    });
    expect(res.statusCode).toBe(400);
    const bad = await call(cookie, "POST", "/api/jobs/import", { roleId: role, title: "Writer", company: "Acme", deadline: "2026-13-45" });
    expect(bad.statusCode).toBe(400);
  });
});
