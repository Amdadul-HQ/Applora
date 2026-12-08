import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { config } from "../src/config.js";
import { db, pool } from "../src/db/index.js";
import { adminActions, appErrors, jobRoles, jobs, sessions, sourcePosts, users } from "../src/db/schema.js";
import { captureError } from "../src/lib/errorLog.js";
import { redis } from "../src/queues.js";
import { runRetention } from "../src/services/retention.js";
import { platformCallsLeft, reservePlatformCall, SpendCapError } from "../src/services/spend.js";

let app: FastifyInstance;
const H = { "x-requested-with": "Applora" };
let n = 0;
async function signUp(email: string) {
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/register",
    headers: { ...H, "x-forwarded-for": `198.18.0.${++n}` },
    payload: { name: "Ops User", email, password: "correct-horse-42" },
  });
  expect(res.statusCode).toBe(201);
  const [u] = await db.select().from(users).where(eq(users.email, email));
  return { id: u!.id, cookie: `ap_session=${res.cookies.find((c) => c.name === "ap_session")!.value}` };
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

describe("spend caps", () => {
  it("stops platform calls at the daily cap, without overshooting under parallel calls", async () => {
    const u = await signUp("spend@test.dev");
    const cap = config.PLATFORM_SEARCH_CALLS_PER_DAY;
    const results = await Promise.allSettled(Array.from({ length: cap + 15 }, () => reservePlatformCall(u.id, "search")));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(cap);
    expect(results.filter((r) => r.status === "rejected" && r.reason instanceof SpendCapError)).toHaveLength(15);
    expect(await platformCallsLeft(u.id, "search")).toBe(0);
    // The AI cap is separate.
    expect(await platformCallsLeft(u.id, "ai")).toBe(config.PLATFORM_AI_CALLS_PER_DAY);
  });
});

describe("error tracking", () => {
  it("groups repeats of one error and reopens it when it comes back", async () => {
    const boom = () => new Error(`Couldn't load application 3f2b1c4d-1111-4222-8333-444455556666 after 3 tries`);
    await captureError(boom(), { source: "worker", where: "mail" });
    await captureError(new Error(`Couldn't load application 9a9b9c9d-1111-4222-8333-444455556666 after 4 tries`), {
      source: "worker",
      where: "mail",
    });
    const rows = await db.select().from(appErrors).where(eq(appErrors.where, "mail"));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.count).toBe(2);
    await db.update(appErrors).set({ resolvedAt: new Date() }).where(eq(appErrors.id, rows[0]!.id));
    await captureError(boom(), { source: "worker", where: "mail" });
    const [again] = await db.select().from(appErrors).where(eq(appErrors.id, rows[0]!.id));
    expect(again!.resolvedAt).toBeNull();
  });

  it("accepts crash reports from the browser", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/client-errors",
      headers: H,
      payload: { message: "Cannot read properties of undefined", path: "/jobs/abc?x=1" },
    });
    expect(res.statusCode).toBe(200);
    const [row] = await db.select().from(appErrors).where(eq(appErrors.source, "web"));
    expect(row).toMatchObject({ where: "/jobs/abc", message: "Cannot read properties of undefined" });
  });
});

describe("data retention", () => {
  it("deletes expired sessions, old checked posts and jobs nobody has, and keeps the rest", async () => {
    const u = await signUp("retention@test.dev");
    await db.insert(sessions).values({ id: "expired-session-token-hash", userId: u.id, expiresAt: new Date(Date.now() - 1000) });
    const old = new Date(Date.now() - 200 * 86_400_000);
    await db.insert(sourcePosts).values({
      userId: u.id,
      channel: "facebook_email",
      externalId: "old-post",
      text: "Not a job",
      verdict: "not_hiring",
      createdAt: old,
    });
    const [orphan] = await db
      .insert(jobs)
      .values({ source: "google", externalId: "orphan-1", title: "Old", company: "Gone Co", updatedAt: old })
      .returning();
    const [fresh] = await db.insert(jobs).values({ source: "google", externalId: "fresh-1", title: "New", company: "Here Co" }).returning();

    const result = await runRetention({ force: true });
    expect(result).toMatchObject({ sessions: 1, checkedPosts: 1, orphanJobs: 1 });
    expect(await db.select().from(jobs).where(eq(jobs.id, orphan!.id))).toHaveLength(0);
    expect(await db.select().from(jobs).where(eq(jobs.id, fresh!.id))).toHaveLength(1);
    // The signed-in session is untouched.
    expect((await call(u.cookie, "GET", "/api/me")).statusCode).toBe(200);
    // Once a day only, unless forced.
    await redis.del(`retention:${new Date().toISOString().slice(0, 10)}`);
    expect(await runRetention()).not.toBeNull();
    expect(await runRetention()).toBeNull();
  });
});

describe("admin", () => {
  let admin: { id: string; cookie: string };
  let member: { id: string; cookie: string };
  beforeAll(async () => {
    admin = await signUp("admin@test.dev");
    member = await signUp("member@test.dev");
    await db.update(users).set({ isAdmin: true }).where(eq(users.id, admin.id));
  });

  it("is invisible to everyone else", async () => {
    expect((await call(member.cookie, "GET", "/api/admin/overview")).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/api/admin/overview" })).statusCode).toBe(401);
    expect((await call(member.cookie, "GET", "/api/me")).json().user.isAdmin).toBe(false);
    expect((await call(admin.cookie, "GET", "/api/me")).json().user.isAdmin).toBe(true);
  });

  it("shows the service at a glance", async () => {
    const res = (await call(admin.cookie, "GET", "/api/admin/overview")).json();
    expect(res.users.total).toBeGreaterThanOrEqual(2);
    expect(res.queues.map((q: { name: string }) => q.name)).toContain("mail");
    expect(res.openErrors).toBeGreaterThanOrEqual(1);
  });

  it("finds users and changes their plan, with an audit record", async () => {
    await db.insert(jobRoles).values([
      { userId: member.id, title: "Designer" },
      { userId: member.id, title: "Illustrator" },
    ]);
    const list = (await call(admin.cookie, "GET", "/api/admin/users?q=member@")).json();
    expect(list.items).toHaveLength(1);
    // The per-user counts are correlated subqueries; they once compared the role's own id and always showed 0.
    expect(list.items[0]).toMatchObject({ roles: 2, applications: 0, platformCalls7d: 0 });
    expect((await call(admin.cookie, "PATCH", `/api/admin/users/${member.id}`, { plan: "pro" })).json().user.plan).toBe("pro");
    const [log] = await db.select().from(adminActions).where(eq(adminActions.targetId, member.id));
    expect(log).toMatchObject({ action: "update_user", adminEmail: "admin@test.dev" });
    expect((await call(admin.cookie, "PATCH", `/api/admin/users/${admin.id}`, { isAdmin: false })).statusCode).toBe(400);
  });

  it("signs a user out everywhere", async () => {
    expect((await call(admin.cookie, "POST", `/api/admin/users/${member.id}/sign-out`)).json().signedOut).toBeGreaterThanOrEqual(1);
    expect((await call(member.cookie, "GET", "/api/me")).statusCode).toBe(401);
  });

  it("lists and resolves errors", async () => {
    const open = (await call(admin.cookie, "GET", "/api/admin/errors")).json().items;
    expect(open.length).toBeGreaterThanOrEqual(1);
    expect((await call(admin.cookie, "PATCH", `/api/admin/errors/${open[0].id}`, { resolved: true })).statusCode).toBe(200);
    const after = (await call(admin.cookie, "GET", "/api/admin/errors")).json().items;
    expect(after.length).toBe(open.length - 1);
  });

  it("reports usage and failed queue jobs", async () => {
    expect((await call(admin.cookie, "GET", "/api/admin/usage")).statusCode).toBe(200);
    expect((await call(admin.cookie, "GET", "/api/admin/queues/mail/failed")).json().items).toEqual([]);
    expect((await call(admin.cookie, "GET", "/api/admin/queues/nope/failed")).statusCode).toBe(404);
  });
});
