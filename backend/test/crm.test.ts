import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { pool } from "../src/db/index.js";
import { redis } from "../src/queues.js";
import { performSend } from "../src/services/applications.js";
import { sendReminderEmails } from "../src/services/crm.js";

let app: FastifyInstance;
const H = { "x-requested-with": "Applora" };
let n = 0;

async function signUp(email: string) {
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/register",
    headers: { ...H, "x-forwarded-for": `192.0.2.${++n}` },
    payload: { name: "Crm User", email, password: "correct-horse-42" },
  });
  expect(res.statusCode).toBe(201);
  await pool.query("update users set email_verified_at = now() where email = $1", [email]);
  return `ap_session=${res.cookies.find((c) => c.name === "ap_session")!.value}`;
}
const call = (cookie: string, method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: unknown) =>
  app.inject({ method, url, headers: { ...H, cookie }, payload: payload as never });

beforeAll(async () => {
  await redis.flushdb();
  app = await buildApp();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  redis.disconnect();
});

describe("job-search CRM", () => {
  let cookie: string;
  let roleId: string;
  let appId: string;

  beforeAll(async () => {
    cookie = await signUp("crm@test.dev");
    roleId = (await call(cookie, "POST", "/api/roles", { title: "Product Designer", keywords: ["figma"] })).json().role.id;
    const f = Buffer.from(
      `------b\r\nContent-Disposition: form-data; name="file"; filename="cv.txt"\r\nContent-Type: text/plain\r\n\r\nProduct designer, Figma.\r\n------b--\r\n`,
    );
    await app.inject({
      method: "POST",
      url: "/api/resumes",
      headers: { ...H, cookie, "content-type": "multipart/form-data; boundary=----b" },
      payload: f,
    });
    await call(cookie, "POST", "/api/mail-accounts/demo");
  });

  async function importJob(company: string, email = true) {
    const res = await call(cookie, "POST", "/api/jobs/import", {
      roleId,
      title: "Product Designer",
      company,
      description: email ? `Figma. Send CV to jobs@${company.toLowerCase()}.test` : "Figma.",
    });
    return res.json().id as string;
  }

  it("puts a sent application into the pipeline with a follow-up date and a timeline", async () => {
    const uj = await importJob("Canvas");
    const draft = (await call(cookie, "POST", "/api/applications", { userJobId: uj, useAi: false })).json().application;
    appId = draft.id;
    await call(cookie, "POST", "/api/applications/send", { ids: [appId] });
    expect(await performSend(appId, true)).toEqual({ sent: true });
    const detail = (await call(cookie, "GET", `/api/applications/${appId}`)).json();
    expect(detail.application.stage).toBe("applied");
    const days = (new Date(detail.application.followUpAt).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    expect(detail.events.map((e: { type: string }) => e.type)).toEqual(["created", "sent"]);
  });

  it("moves stages, keeps notes and lets only notes be deleted", async () => {
    expect((await call(cookie, "PATCH", `/api/applications/${appId}/tracking`, { stage: "replied" })).statusCode).toBe(200);
    expect(
      (await call(cookie, "POST", `/api/applications/${appId}/notes`, { body: "Recruiter asked for a portfolio link." })).statusCode,
    ).toBe(201);
    const events = (await call(cookie, "GET", `/api/applications/${appId}`)).json().events as { id: string; type: string; body: string }[];
    expect(events.find((e) => e.type === "stage")!.body).toBe("Moved from Applied to Replied");
    const note = events.find((e) => e.type === "note")!;
    const sent = events.find((e) => e.type === "sent")!;
    expect((await call(cookie, "DELETE", `/api/applications/${appId}/notes/${sent.id}`)).statusCode).toBe(404);
    expect((await call(cookie, "DELETE", `/api/applications/${appId}/notes/${note.id}`)).statusCode).toBe(200);
  });

  it("schedules an interview, moves the stage and exports it to a calendar", async () => {
    const startsAt = new Date(Date.now() + 3 * 3_600_000).toISOString();
    const res = await call(cookie, "POST", `/api/applications/${appId}/interviews`, {
      startsAt,
      kind: "video",
      location: "https://meet.example/abc",
      withWhom: "Rina, Head of Design",
    });
    expect(res.statusCode).toBe(201);
    const detail = (await call(cookie, "GET", `/api/applications/${appId}`)).json();
    expect(detail.application.stage).toBe("interviewing");
    const ics = await call(cookie, "GET", `/api/interviews/${res.json().interview.id}/calendar.ics`);
    expect(ics.headers["content-type"]).toContain("text/calendar");
    expect(ics.body).toContain("SUMMARY:Interview: Product Designer at Canvas");
    expect(ics.body).toContain("LOCATION:https://meet.example/abc");
  });

  it("keeps contacts per company and shows them on the company page", async () => {
    const res = await call(cookie, "POST", "/api/contacts", {
      applicationId: appId,
      name: "Rina Akter",
      title: "Head of Design",
      email: "rina@canvas.test",
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().contact.companyKey).toBe("canvas");
    const companies = (await call(cookie, "GET", "/api/companies")).json().items as {
      key: string;
      contacts: number;
      furthestStage: string;
    }[];
    const canvas = companies.find((c) => c.key === "canvas");
    expect(canvas).toMatchObject({ contacts: 1, furthestStage: "interviewing", people: ["Rina Akter"], applications: 1, drafts: 0 });
    // The list carries what the Companies table shows: best match, where, and the newest activity.
    expect(canvas).toHaveProperty("bestMatch");
    expect(canvas).toHaveProperty("locations");
    expect(canvas).toHaveProperty("lastActivity");
    const page = (await call(cookie, "GET", "/api/companies/canvas")).json();
    expect(page.contacts[0].name).toBe("Rina Akter");
    expect(page.jobs[0].application.stage).toBe("interviewing");
    expect(page.jobs[0]).toHaveProperty("salary");
    expect(page.lastActivity).toBeTruthy();
  });

  it("records applications made on a company's site, and ones for jobs found elsewhere", async () => {
    const uj = await importJob("Siteonly", false);
    const marked = await call(cookie, "POST", `/api/jobs/${uj}/applied`, {
      appliedAt: "2026-12-01",
      note: "Applied through their careers page.",
    });
    expect(marked.statusCode).toBe(201);
    expect(marked.json().application).toMatchObject({ method: "external", status: "sent", stage: "applied" });
    expect((await call(cookie, "POST", `/api/jobs/${uj}/applied`, {})).statusCode).toBe(409);

    const manual = await call(cookie, "POST", "/api/applications/manual", {
      title: "UX Lead",
      company: "Elsewhere Inc",
      url: "https://elsewhere.test/jobs/1",
      stage: "replied",
    });
    expect(manual.statusCode).toBe(201);
    expect(manual.json().application.stage).toBe("replied");
    expect((await call(cookie, "DELETE", `/api/applications/${manual.json().application.id}`)).statusCode).toBe(200);
  });

  it("searches, filters and counts the pipeline", async () => {
    const all = (await call(cookie, "GET", "/api/applications?view=pipeline&pageSize=10")).json();
    expect(all.total).toBe(2);
    expect(all.counts).toMatchObject({ interviewing: 1, applied: 1 });
    expect(all.items.find((i: { id: string }) => i.id === appId).nextInterviewAt).toBeTruthy();
    expect((await call(cookie, "GET", "/api/applications?view=pipeline&q=siteonly")).json().total).toBe(1);
    expect((await call(cookie, "GET", "/api/applications?stage=closed")).json().total).toBe(0);
    const dash = (await call(cookie, "GET", "/api/dashboard")).json();
    expect(dash.pipeline).toMatchObject({ interviewing: 1, applied: 1 });
    expect(dash.responseRate).toBe(50);
    expect(dash.upcomingInterviews).toHaveLength(1);
  });

  it("emails one reminder for follow-ups and upcoming interviews, then not again", async () => {
    await pool.query("update applications set follow_up_at = now() - interval '1 hour' where id = $1", [appId]);
    const first = await sendReminderEmails();
    expect(first.sent).toBeGreaterThanOrEqual(1);
    expect((await sendReminderEmails()).sent).toBe(0);
    await call(cookie, "PATCH", "/api/me", { emailReminders: false });
    await call(cookie, "PATCH", `/api/applications/${appId}/tracking`, { followUpAt: "2020-01-01" });
    expect((await sendReminderEmails()).sent).toBe(0);
  });

  it("keeps everything private to its owner", async () => {
    const other = await signUp("crm-other@test.dev");
    expect((await call(other, "GET", `/api/applications/${appId}`)).statusCode).toBe(404);
    expect((await call(other, "PATCH", `/api/applications/${appId}/tracking`, { stage: "offer" })).statusCode).toBe(404);
    expect((await call(other, "POST", `/api/applications/${appId}/notes`, { body: "hi" })).statusCode).toBe(404);
    expect((await call(other, "POST", "/api/contacts", { applicationId: appId, name: "X" })).statusCode).toBe(404);
    expect((await call(other, "GET", "/api/companies/canvas")).statusCode).toBe(404);
    expect((await call(other, "GET", "/api/interviews")).json().items).toHaveLength(0);
  });
});
