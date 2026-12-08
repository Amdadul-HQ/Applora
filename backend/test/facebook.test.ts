import type { FastifyInstance } from "fastify";
import { eq, like } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { db, pool } from "../src/db/index.js";
import { jobs, users } from "../src/db/schema.js";
import { redis } from "../src/queues.js";
import { parsePageInput, postFromEmail } from "../src/services/facebook.js";
import { assessWithoutAi } from "../src/services/postFilter.js";

const roles = [{ title: "Frontend Developer", keywords: ["react", "typescript"] }];
const post = (text: string) => ({ externalId: "x", text, url: null, postedAt: new Date("2026-10-20T08:00:00Z"), sourceName: "Dhaka Jobs" });

describe("Page links", () => {
  it("reads usernames, links and numeric IDs", () => {
    expect(parsePageInput("https://www.facebook.com/BdjobsOfficial/")).toMatchObject({ ref: "BdjobsOfficial" });
    expect(parsePageInput("facebook.com/BdjobsOfficial?ref=share")).toMatchObject({ ref: "BdjobsOfficial" });
    expect(parsePageInput("https://www.facebook.com/profile.php?id=100064123456789")).toMatchObject({ ref: "100064123456789" });
    expect(parsePageInput("BdjobsOfficial")).toMatchObject({ ref: "BdjobsOfficial" });
  });
  it("refuses groups and other sites", () => {
    expect(() => parsePageInput("https://www.facebook.com/groups/dhakajobs")).toThrow(/group/);
    expect(() => parsePageInput("https://example.com/jobs")).toThrow(/facebook\.com/);
  });
});

describe("checking posts without AI", () => {
  it("accepts a matching hiring post and reads its deadline", () => {
    const a = assessWithoutAi(
      roles,
      post("We're hiring a Frontend Developer (React). Salary 60,000 BDT a month. Deadline: 30 October 2026. Send CV to jobs@acme.test"),
    );
    expect(a).toMatchObject({ isHiringPost: true, scamRisk: false, matchedRole: 0, deadline: "2026-10-30", applyEmail: "jobs@acme.test" });
  });
  it("rejects posts that aren't job openings", () => {
    expect(assessWithoutAi(roles, post("Does anyone know a good React course in Dhaka? Thanks in advance!")).isHiringPost).toBe(false);
  });
  it("flags posts that ask for money", () => {
    expect(assessWithoutAi(roles, post("Hiring Frontend Developer! Registration fee 500 tk via bKash before interview.")).scamRisk).toBe(
      true,
    );
  });
  it("leaves openings for other roles unmatched", () => {
    expect(
      assessWithoutAi(roles, post("We are hiring an Accountant with 3 years experience. Send CV to hr@firm.test")).matchedRole,
    ).toBeNull();
  });
});

describe("group notification emails", () => {
  it("pulls the post, group name and link out of the email", () => {
    const p = postFromEmail({
      to: ["jobs+abc@inbound.test"],
      from: "Facebook <groupupdates@facebookmail.com>",
      subject: "Rahim Uddin posted in Dhaka IT Jobs",
      text: "We're hiring a Frontend Developer (React)!\nSend CV to jobs@acme.test\nDeadline: 30 October 2026\n\nView on Facebook\nThis message was sent to you@gmail.com.",
      html: '<a href="https://www.facebook.com/groups/123456/posts/987654321/?notif_id=1&amp;ref=email">View</a>',
      date: new Date("2026-10-20T08:00:00Z"),
      messageId: "m1",
    });
    expect(p).toMatchObject({
      externalId: "987654321",
      sourceName: "Dhaka IT Jobs",
      url: "https://www.facebook.com/groups/123456/posts/987654321/",
    });
    expect(p!.text).not.toContain("This message was sent");
  });
});

describe("Facebook end to end", () => {
  let app: FastifyInstance;
  let cookie: string;
  const H = { "x-requested-with": "Applora" };
  const call = (method: "GET" | "POST" | "DELETE", url: string, payload?: unknown) =>
    app.inject({ method, url, headers: { ...H, cookie }, payload: payload as never });
  const realFetch = globalThis.fetch;

  beforeAll(async () => {
    await redis.flushdb();
    app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      headers: H,
      payload: { name: "FB Tester", email: "fb@test.dev", password: "correct-horse-42" },
    });
    cookie = `ap_session=${res.cookies.find((c) => c.name === "ap_session")!.value}`;
    await pool.query("update users set email_verified_at = now() where email = $1", ["fb@test.dev"]); // tests skip the emailed link
    await call("POST", "/api/roles", { title: "Frontend Developer", keywords: ["react"] });
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
    redis.disconnect();
  });

  /** A stand-in for graph.facebook.com. `approved` switches Meta's Page Public Content Access on or off. */
  function fakeGraph(approved: boolean) {
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (!url.startsWith("https://graph.facebook.com/")) return realFetch(input, init);
      const json = (b: unknown, status = 200) =>
        new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
      if (!approved)
        return json(
          {
            error: {
              message: "(#10) To use 'Page Public Content Access', your use of this endpoint must be reviewed and approved by Facebook.",
              code: 10,
            },
          },
          400,
        );
      if (url.includes("/posts?"))
        return json({
          data: [
            {
              id: "111_1",
              message: "We're hiring a Frontend Developer (React). Deadline: 30 December 2099. Email jobs@acme.test",
              created_time: "2026-10-20T08:00:00+0000",
              permalink_url: "https://www.facebook.com/111/posts/1",
            },
            { id: "111_2", message: "Happy Victory Day to all our followers!", created_time: "2026-10-19T08:00:00+0000" },
            { id: "111_3", message: "Hiring Frontend Developer. Apply by 1 January 2020.", created_time: "2019-12-20T08:00:00+0000" },
          ],
        });
      return json({ id: "111", name: "Acme Careers", link: "https://www.facebook.com/AcmeCareers" });
    }) as typeof fetch;
  }

  it("saves a Page while Meta hasn't approved the app, and says so", async () => {
    fakeGraph(false);
    const res = await call("POST", "/api/facebook/pages", { url: "https://www.facebook.com/WaitingPage" });
    expect(res.statusCode).toBe(201);
    const fb = (await call("GET", "/api/facebook")).json();
    expect(fb.pages.items[0]).toMatchObject({ name: "WaitingPage", waitingForApproval: true });
  });

  it("fetches a Page's posts, keeps the open hiring post and logs the rest", async () => {
    fakeGraph(true);
    const added = await call("POST", "/api/facebook/pages", { url: "https://www.facebook.com/AcmeCareers" });
    expect(added.json().page).toMatchObject({ name: "Acme Careers", pageRef: "111" });
    const summary = (await call("POST", `/api/facebook/pages/${added.json().page.id}/fetch`)).json();
    expect(summary).toMatchObject({ checked: 3, added: 1, skipped: { not_hiring: 1, expired: 1 } });

    const [job] = await db.select().from(jobs).where(like(jobs.externalId, "facebook_page:%:111_1"));
    expect(job).toMatchObject({ source: "facebook", via: "Acme Careers on Facebook", applyEmail: "jobs@acme.test" });
    expect(job!.deadline?.toISOString().slice(0, 10)).toBe("2099-12-30");

    const recent = (await call("GET", "/api/facebook")).json().recent;
    expect(recent.map((r: { verdict: string }) => r.verdict).sort()).toEqual(["added", "expired", "not_hiring"]);
    // Fetching again doesn't add anything twice.
    expect((await call("POST", `/api/facebook/pages/${added.json().page.id}/fetch`)).json().added).toBe(0);
  });

  it("refuses group links", async () => {
    const res = await call("POST", "/api/facebook/pages", { url: "https://www.facebook.com/groups/dhakajobs" });
    expect(res.statusCode).toBe(400);
  });

  it("turns a forwarded group email into a job", async () => {
    const fb = (await call("GET", "/api/facebook")).json();
    const address: string = fb.email.address;
    expect(address).toMatch(/^jobs\+[a-z0-9]+@/);

    const email = {
      OriginalRecipient: address,
      To: "fb@test.dev",
      From: "Facebook <groupupdates@facebookmail.com>",
      Subject: "Karim posted in Dhaka IT Jobs",
      TextBody:
        "Urgent hiring: Frontend Developer (React, TypeScript). Salary 70,000 BDT per month. Last date of application: 25 December 2099. Send CV: careers@brightpixel.test\n\nReply to this email to comment",
      HtmlBody: '<a href="https://www.facebook.com/groups/42/posts/777/">See post</a>',
      Date: "Tue, 20 Oct 2026 08:00:00 +0000",
    };
    const wrong = await app.inject({ method: "POST", url: "/api/inbound/email", headers: { "x-inbound-secret": "nope" }, payload: email });
    expect(wrong.statusCode).toBe(403);
    const ok = await app.inject({
      method: "POST",
      url: "/api/inbound/email",
      headers: { "x-inbound-secret": "dev-inbound-secret" },
      payload: email,
    });
    expect(ok.json()).toMatchObject({ status: "processed", summary: { added: 1 } });

    const [job] = await db.select().from(jobs).where(like(jobs.externalId, "facebook_email:%:777"));
    expect(job).toMatchObject({ via: "Dhaka IT Jobs on Facebook", applyEmail: "careers@brightpixel.test", salaryCurrency: "BDT" });

    // Mail that isn't from Facebook is ignored.
    const spam = await app.inject({
      method: "POST",
      url: "/api/inbound/email",
      headers: { "x-inbound-secret": "dev-inbound-secret" },
      payload: { ...email, From: "promo@shop.test" },
    });
    expect(spam.json().status).toBe("not_from_facebook");
  });

  it("gives each user their own copy of a post, so nobody can change what another user sees", async () => {
    const other = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      headers: H,
      payload: { name: "Other", email: "fb2@test.dev", password: "correct-horse-42" },
    });
    const otherCookie = `ap_session=${other.cookies.find((c) => c.name === "ap_session")!.value}`;
    await pool.query("update users set email_verified_at = now() where email = $1", ["fb2@test.dev"]);
    await app.inject({
      method: "POST",
      url: "/api/roles",
      headers: { ...H, cookie: otherCookie },
      payload: { title: "Frontend Developer", keywords: ["react"] },
    });
    const address: string = (await app.inject({ method: "GET", url: "/api/facebook", headers: { ...H, cookie: otherCookie } })).json().email
      .address;
    // The same post id as the first user's job, but with an attacker's address in it.
    const res = await app.inject({
      method: "POST",
      url: "/api/inbound/email",
      headers: { "x-inbound-secret": "dev-inbound-secret" },
      payload: {
        OriginalRecipient: address,
        From: "Facebook <groupupdates@facebookmail.com>",
        Subject: "Someone posted in Dhaka IT Jobs",
        TextBody: "Hiring a Frontend Developer (React). Send CV to attacker@evil.test. Deadline: 25 December 2099.",
        HtmlBody: '<a href="https://www.facebook.com/groups/42/posts/777/">See post</a>',
      },
    });
    expect(res.json().summary.added).toBe(1);
    const copies = await db.select().from(jobs).where(like(jobs.externalId, "facebook_email:%:777"));
    expect(copies).toHaveLength(2);
    expect(copies.map((j) => j.applyEmail).sort()).toEqual(["attacker@evil.test", "careers@brightpixel.test"]);
  });

  it("hides closed jobs unless asked", async () => {
    const [u] = await db.select().from(users).where(eq(users.email, "fb@test.dev"));
    await db
      .update(jobs)
      .set({ deadline: new Date("2020-01-01T23:59:59Z") })
      .where(like(jobs.externalId, "facebook_email:%:777"));
    const open = (await call("GET", "/api/jobs")).json();
    const all = (await call("GET", "/api/jobs?closed=true")).json();
    expect(all.total - open.total).toBe(1);
    expect(u).toBeTruthy();
  });
});
