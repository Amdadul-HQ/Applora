import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, pool } from "../src/db/index.js";
import { jobRoles, resumes, userApiKeys, userJobs, users, type JobRole } from "../src/db/schema.js";
import { encryptJson } from "../src/lib/crypto.js";
import { extractDeadline } from "../src/lib/deadline.js";
import { scoreMatch } from "../src/lib/match.js";
import { extractApplyEmail, normalizeCompany, tokenize } from "../src/lib/text.js";
import { redis, searchQueue } from "../src/queues.js";
import { createDraft } from "../src/services/applications.js";
import { fingerprintOf, rescoreRole, storeAndScore } from "../src/services/search/index.js";
import { runSchedulerTick } from "../src/services/scheduler.js";
import type { FoundJob } from "../src/services/search/types.js";

const quiet = { info: () => undefined, warn: () => undefined };
let n = 0;
async function user(plan: "free" | "pro" = "free") {
  const [u] = await db
    .insert(users)
    .values({ email: `dq${++n}@test.dev`, name: "DQ", passwordHash: "x", plan, emailVerifiedAt: new Date() })
    .returning();
  return u!;
}
async function role(userId: string, values: Partial<JobRole> = {}) {
  const [r] = await db
    .insert(jobRoles)
    .values({ userId, title: "Frontend Developer", keywords: ["react"], ...values })
    .returning();
  return r!;
}
const posting = (source: FoundJob["source"], externalId: string, extra: Partial<FoundJob> = {}): FoundJob => ({
  source,
  externalId,
  title: "Senior Frontend Developer",
  company: "Northwind Labs Ltd",
  location: "Dhaka, Bangladesh",
  remote: false,
  description: "React and TypeScript. Email jobs@northwind.test",
  applyEmail: "jobs@northwind.test",
  ...extra,
});

beforeAll(async () => {
  await redis.flushdb();
});
afterAll(async () => {
  await pool.end();
  redis.disconnect();
});

describe("text helpers", () => {
  it("picks the application address, not a side address", () => {
    expect(extractApplyEmail("If you need accommodation contact accessibility@acme.com. Apply on our careers site.")).toBeNull();
    expect(extractApplyEmail("Contact hrithik.roy@gmail.com or send your CV to recruiting@acme.com")).toBe("recruiting@acme.com");
    expect(extractApplyEmail("Questions? info@acme.test. Send your resume to amina@acme.test")).toBe("amina@acme.test");
  });
  it("keeps words in every script and only drops legal endings", () => {
    expect(tokenize("সফটওয়্যার ইঞ্জিনিয়ার")).toEqual(["সফটওয়্যার", "ইঞ্জিনিয়ার"]);
    expect(normalizeCompany("The Private Bank Ltd")).toBe("the private bank");
    expect(normalizeCompany("Acme Pvt. Ltd.")).toBe("acme");
  });
  it("reads numeric dates month first for US postings", () => {
    const posted = new Date("2026-10-20T08:00:00Z");
    expect(extractDeadline("Apply by 11/05/2026", posted, { monthFirst: true })?.toISOString().slice(0, 10)).toBe("2026-11-05");
    expect(extractDeadline("Apply by 11/05/2026", posted)?.toISOString().slice(0, 10)).toBe("2026-05-11");
  });
});

describe("scoring", () => {
  const job = (title: string, description: string, location: string | null = null) => ({
    title,
    description,
    location,
    remote: false,
    salaryMin: null,
    salaryMax: null,
    salaryPeriod: null,
  });
  const role = { title: "Frontend Engineer", keywords: ["go"], location: "New York", remoteOnly: false, minSalary: null };
  it("matches keywords and places as whole words", () => {
    expect(scoreMatch({ role, job: job("Frontend Engineer", "Join Google. Good ongoing work.") }).reasons).not.toContain("Mentions go");
    expect(scoreMatch({ role, job: job("Frontend Engineer", "We write Go and React.") }).reasons).toContain("Mentions go");
    expect(scoreMatch({ role, job: job("Frontend Engineer", "", "New Delhi, India") }).reasons.join()).not.toContain("New Delhi");
    expect(scoreMatch({ role, job: job("Frontend Engineer", "", "New York, NY") }).reasons).toContain("In New York, NY");
  });
  it("doesn't call everyday words a CV match", () => {
    const cv = "Frontend engineer. React, TypeScript, Next.js, accessibility, Storybook. Strong communication skills, team player.";
    const accountant =
      "We are looking for an accountant to manage ledgers, payroll and the annual audit. Strong communication skills, great team, good salary, excellent benefits.";
    expect(scoreMatch({ role: { ...role, keywords: [] }, job: job("Accountant", accountant), resumeText: cv }).reasons.join()).not.toMatch(
      /overlap/,
    );
  });
});

describe("one posting, several sources", () => {
  it("doesn't merge postings from unknown companies", () => {
    expect(fingerprintOf({ title: "Developer", company: "Unknown", location: null, remote: false })).toBeNull();
    expect(fingerprintOf({ title: "Developer", company: "Acme", location: "Dhaka", remote: false })).toBeTruthy();
  });

  it("adds a posting once, even when a second source finds it in a later search", async () => {
    const u = await user();
    const r = await role(u.id);
    expect(await storeAndScore(r, [posting("jsearch", "js-1")])).toBe(1);
    expect(await storeAndScore(r, [posting("google", "g-1", { company: "Northwind Labs" })])).toBe(0);
    const rows = await db.select().from(userJobs).where(eq(userJobs.userId, u.id));
    expect(rows).toHaveLength(1);
  });

  it("refuses a second application to the same posting under another source", async () => {
    const u = await user();
    const r = await role(u.id);
    await db.insert(resumes).values({
      userId: u.id,
      label: "CV",
      fileName: "cv.txt",
      mimeType: "text/plain",
      sizeBytes: 10,
      storageKey: "x",
      textContent: "React",
    });
    await storeAndScore(r, [posting("jsearch", "js-2")]);
    const [first] = await db.select().from(userJobs).where(eq(userJobs.userId, u.id));
    // Simulate the twin arriving for a user who had it before fingerprints existed.
    await db.insert(userJobs).values({ userId: u.id, jobId: (await storeTwin(u.id, r)).id, roleId: r.id });
    const { mailAccounts } = await import("../src/db/schema.js");
    const [mb] = await db
      .insert(mailAccounts)
      .values({ userId: u.id, provider: "smtp", email: "me@test.dev", credentials: encryptJson({}), isDefault: true })
      .returning();
    await createDraft(u, { userJobId: first!.id, useAi: false, mailAccountId: mb!.id });
    const twin = await db.select().from(userJobs).where(eq(userJobs.userId, u.id));
    const other = twin.find((t) => t.id !== first!.id)!;
    await expect(createDraft(u, { userJobId: other.id, useAi: false, mailAccountId: mb!.id })).rejects.toThrow(/another job site/);
  });

  it("keeps a job with the role it fits best", async () => {
    const u = await user();
    const good = await role(u.id, { title: "Frontend Developer", keywords: ["react"] });
    const poor = await role(u.id, { title: "Data Analyst", keywords: ["sql"] });
    await storeAndScore(good, [posting("google", "g-best")]);
    const [before] = await db.select().from(userJobs).where(eq(userJobs.userId, u.id));
    await storeAndScore(poor, [posting("google", "g-best")]);
    const [after] = await db.select().from(userJobs).where(eq(userJobs.userId, u.id));
    expect(after!.roleId).toBe(good.id);
    expect(after!.matchScore).toBe(before!.matchScore);
  });

  it("rescores every job of a role in one go", async () => {
    const u = await user();
    const r = await role(u.id, { keywords: [] });
    await storeAndScore(
      r,
      Array.from({ length: 30 }, (_, i) => posting("adzuna", `az-${i}`, { company: `Company ${i}` })),
    );
    const [updated] = await db
      .update(jobRoles)
      .set({ keywords: ["react", "typescript"] })
      .where(eq(jobRoles.id, r.id))
      .returning();
    await rescoreRole(updated!);
    const rows = await db
      .select()
      .from(userJobs)
      .where(and(eq(userJobs.userId, u.id), eq(userJobs.roleId, r.id)));
    expect(rows).toHaveLength(30);
    expect(rows.every((x) => x.matchReasons.some((m) => m.includes("react")))).toBe(true);
  });
});

async function storeTwin(userId: string, _role: JobRole) {
  const { jobs } = await import("../src/db/schema.js");
  const [j] = await db
    .insert(jobs)
    .values({ ...posting("google", `twin-${userId}`, { company: "Northwind Labs" }), fingerprint: fingerprintOf(posting("google", "t")) })
    .returning();
  return j!;
}

describe("scheduler", () => {
  const waiting = async () => (await searchQueue.getJobs(["waiting", "prioritized", "delayed"])).map((j) => j!.data);

  it("searches free roles daily, and every few hours on the user's own keys only", async () => {
    await searchQueue.obliterate({ force: true });
    const free = await user("free");
    await db
      .insert(userApiKeys)
      .values({ userId: free.id, provider: "serpapi", secret: encryptJson({ apiKey: "own-key" }), hint: "…-key" });
    const h = (hours: number) => new Date(Date.now() - hours * 3_600_000);
    const fresh = await role(free.id, { lastSearchedAt: h(1), fullSearchedAt: h(1) }); // searched an hour ago: not due
    const ownDue = await role(free.id, { lastSearchedAt: h(7), fullSearchedAt: h(7) }); // own keys due, full search not
    const fullDue = await role(free.id, { lastSearchedAt: h(2), fullSearchedAt: h(30) }); // daily full search due
    await runSchedulerTick(quiet);
    const jobs = await waiting();
    const byRole = new Map(jobs.map((j) => [j.roleId, j]));
    expect(byRole.has(fresh.id)).toBe(false);
    expect(byRole.get(ownDue.id)?.ownKeysOnly).toBe(true);
    expect(byRole.get(fullDue.id)?.ownKeysOnly).toBe(false);
  });

  it("doesn't let roles with nothing to search with block the queue", async () => {
    const free = await user("free"); // no keys at all in tests
    const r = await role(free.id);
    await runSchedulerTick(quiet);
    const [after] = await db.select().from(jobRoles).where(eq(jobRoles.id, r.id));
    expect(after!.lastSearchedAt).not.toBeNull();
  });

  it("queues a role once while a run is waiting", async () => {
    await searchQueue.obliterate({ force: true });
    const u = await user("pro");
    const r = await role(u.id);
    const { enqueueSearch } = await import("../src/queues.js");
    await enqueueSearch(r.id);
    await enqueueSearch(r.id);
    expect((await waiting()).filter((j) => j.roleId === r.id)).toHaveLength(1);
  });
});
