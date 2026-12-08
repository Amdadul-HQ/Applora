import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { db, pool } from "../src/db/index.js";
import { userApiKeys } from "../src/db/schema.js";
import { redis } from "../src/queues.js";
import { aiKeyChecker, keyVerifiers } from "../src/services/userKeys.js";

let app: FastifyInstance;
const H = { "x-requested-with": "Applora" };
const FAKE_ANTHROPIC = "sk-ant-api03-test-key-not-real-abcd";
const FAKE_SERP = "serp-test-key-not-real-wxyz";

async function signUp(email: string) {
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/register",
    headers: H,
    payload: { name: "Key Tester", email, password: "correct-horse-42" },
  });
  expect(res.statusCode).toBe(201);
  await pool.query("update users set email_verified_at = now() where email = $1", [email]); // tests skip the emailed link
  return `ap_session=${res.cookies.find((c) => c.name === "ap_session")!.value}`;
}
const call = (cookie: string, method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: unknown) =>
  app.inject({ method, url, headers: { ...H, cookie }, payload: payload as never });

beforeAll(async () => {
  await redis.flushdb();
  app = await buildApp();
  // No real network calls: accept keys that look right, reject one marked "bad".
  for (const p of ["serpapi", "jsearch", "adzuna"] as const) {
    keyVerifiers[p] = async (s) =>
      s.apiKey.includes("bad")
        ? { ok: false, error: "Provider rejected this key." }
        : { ok: true, note: p === "serpapi" ? "100 searches left this month." : undefined };
  }
  aiKeyChecker.check = async (_p, input) =>
    input.apiKey.includes("bad")
      ? { ok: false, error: "Provider rejected this key." }
      : { ok: true, baseUrl: "https://api.anthropic.com", models: ["claude-opus-5-5"], model: "claude-opus-5-5" };
});
afterAll(async () => {
  await app.close();
  await pool.end();
  redis.disconnect();
});

describe("bring your own API key", () => {
  let cookie: string;
  let roleId: string;
  let userJobId: string;

  beforeAll(async () => {
    cookie = await signUp("byok@test.dev");
    roleId = (await call(cookie, "POST", "/api/roles", { title: "Frontend Developer" })).json().role.id;
    userJobId = (
      await call(cookie, "POST", "/api/jobs/import", {
        roleId,
        title: "Frontend Developer",
        company: "Acme",
        description: "React. Email jobs@acme.test",
      })
    ).json().id;
  });

  it("keeps AI locked on Free without a key", async () => {
    const me = (await call(cookie, "GET", "/api/me")).json();
    expect(me.access.ai.enabled).toBe(false);
    const res = await call(cookie, "POST", `/api/jobs/${userJobId}/research`, {});
    expect(res.statusCode).toBe(402);
    expect(res.json().error.message).toContain("own AI API key");
  });

  it("rejects keys that fail the check or have the wrong format", async () => {
    expect((await call(cookie, "PUT", "/api/keys/anthropic", { apiKey: "not-an-anthropic-key" })).statusCode).toBe(400);
    const bad = await call(cookie, "PUT", "/api/keys/anthropic", { apiKey: "sk-ant-api03-bad-key-1234" });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.message).toBe("Provider rejected this key.");
    expect((await call(cookie, "PUT", "/api/keys/adzuna", { apiKey: "adzuna-key-1234" })).statusCode).toBe(400); // missing app ID
    expect((await call(cookie, "PUT", "/api/keys/notreal", { apiKey: "whatever-1234" })).statusCode).toBe(404);
  });

  it("saves an Anthropic key encrypted and never sends it back", async () => {
    const res = await call(cookie, "PUT", "/api/keys/anthropic", { apiKey: FAKE_ANTHROPIC });
    expect(res.statusCode).toBe(200);
    expect(res.json().access.ai).toMatchObject({ enabled: true, source: "own", provider: "anthropic", model: "claude-opus-5-5" });

    const list = await call(cookie, "GET", "/api/keys");
    expect(list.body).not.toContain(FAKE_ANTHROPIC);
    const anthropic = list.json().providers.find((p: { id: string }) => p.id === "anthropic");
    expect(anthropic.saved.hint).toBe("…abcd");

    const [row] = await db.select().from(userApiKeys).where(eq(userApiKeys.provider, "anthropic"));
    expect(row!.secret).not.toContain(FAKE_ANTHROPIC);
  });

  it("unlocks AI features on the Free plan with the user's own key", async () => {
    const me = (await call(cookie, "GET", "/api/me")).json();
    expect(me.user.plan).toBe("free");
    expect(me.access).toMatchObject({ aiEmails: true, researchPerMonth: 300 });
    const res = await call(cookie, "POST", `/api/jobs/${userJobId}/research`, {});
    expect(res.statusCode).toBe(202);
    expect(res.json().research.status).toBe("pending");
  });

  it("turns on job search with the user's own search key", async () => {
    expect((await call(cookie, "POST", `/api/roles/${roleId}/search`)).statusCode).toBe(503);
    const saved = await call(cookie, "PUT", "/api/keys/serpapi", { apiKey: FAKE_SERP });
    expect(saved.json().note).toBe("100 searches left this month.");
    const roles = (await call(cookie, "GET", "/api/roles")).json();
    expect(roles.providers).toEqual([
      { id: "google", label: "Google Jobs (SerpApi)", ownKey: true, free: false },
      { id: "google_web", label: "Google Search (hiring posts)", ownKey: true, free: false },
    ]);
    expect((await call(cookie, "POST", `/api/roles/${roleId}/search`)).statusCode).toBe(200);
    // Sync searches every active role at once and says which ones it queued.
    const sync = await call(cookie, "POST", "/api/roles/sync");
    expect(sync.statusCode).toBe(200);
    expect(sync.json()).toMatchObject({ roleIds: [roleId], queued: 1, skipped: 0 });
    expect((await call(cookie, "GET", "/api/me")).json().access).toMatchObject({ ownSearch: true, searchesPerDay: 50 });
  });

  it("locks AI again when the key is removed", async () => {
    const res = await call(cookie, "DELETE", "/api/keys/anthropic");
    expect(res.json().access.ai.enabled).toBe(false);
  });

  it("keeps each user's keys private", async () => {
    const other = await signUp("byok-other@test.dev");
    const list = (await call(other, "GET", "/api/keys")).json();
    expect(list.providers.every((p: { saved: unknown }) => p.saved === null)).toBe(true);
  });

  it("gives Pro AI only through the platform key", async () => {
    // The test server has no platform Anthropic key, so Pro alone can't use AI here.
    const pro = await signUp("byok-pro@test.dev");
    await call(pro, "POST", "/api/billing/checkout");
    const me = (await call(pro, "GET", "/api/me")).json();
    expect(me.user.plan).toBe("pro");
    expect(me.access.ai.enabled).toBe(false);
    await call(pro, "PUT", "/api/keys/anthropic", { apiKey: FAKE_ANTHROPIC });
    expect((await call(pro, "GET", "/api/me")).json().access.ai).toMatchObject({ enabled: true, source: "own" });
  });
});
