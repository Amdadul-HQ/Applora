import { and, count, eq, gte, inArray } from "drizzle-orm";
import { db } from "../db/index.js";
import { applications, companyResearch, jobRoles, resumes, type User } from "../db/schema.js";
import { randomUUID } from "node:crypto";
import { conflict, planLimit } from "../lib/errors.js";
import { redis } from "../queues.js";
import { limitsFor, PLANS, startOfMonth } from "../lib/plans.js";

export async function usageFor(user: User) {
  const month = startOfMonth();
  const [[roles], [cvs], [apps], [research]] = await Promise.all([
    db.select({ n: count() }).from(jobRoles).where(eq(jobRoles.userId, user.id)),
    db.select({ n: count() }).from(resumes).where(eq(resumes.userId, user.id)),
    db
      .select({ n: count() })
      .from(applications)
      .where(
        and(
          eq(applications.userId, user.id),
          inArray(applications.status, ["queued", "sending", "sent"]),
          gte(applications.updatedAt, month),
        ),
      ),
    db
      .select({ n: count() })
      .from(companyResearch)
      .where(and(eq(companyResearch.userId, user.id), gte(companyResearch.createdAt, month))),
  ]);
  return {
    roles: roles?.n ?? 0,
    resumes: cvs?.n ?? 0,
    applicationsThisMonth: apps?.n ?? 0,
    researchThisMonth: research?.n ?? 0,
  };
}

const upgrade = " Upgrade to Pro for more.";

export async function assertCanAdd(user: User, what: "roles" | "resumes") {
  const usage = await usageFor(user);
  const limit = limitsFor(user.plan)[what];
  if (usage[what] >= limit) {
    throw planLimit(
      `The ${PLANS[user.plan].name} plan allows ${limit} ${what === "roles" ? "job roles" : "CVs"}.${user.plan === "free" ? upgrade : ""}`,
    );
  }
}

export async function assertCanSend(user: User, extra = 1) {
  const usage = await usageFor(user);
  const limit = limitsFor(user.plan).applicationsPerMonth;
  if (usage.applicationsThisMonth + extra > limit) {
    throw planLimit(
      `You've reached ${limit} applications this month on the ${PLANS[user.plan].name} plan.${user.plan === "free" ? upgrade : ""}`,
    );
  }
}

/** `limit` comes from resolveAccess: higher when the user brings their own Anthropic key. */
export async function assertCanResearch(user: User, limit: number) {
  if (limit === 0) throw planLimit("AI company research needs Pro, or your own AI API key.");
  const usage = await usageFor(user);
  if (usage.researchThisMonth >= limit) throw planLimit(`You've used all ${limit} research reports this month.`);
}

const RELEASE = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`;

/**
 * Runs `fn` while holding a per-user lock, so a limit check and the insert it allows can't interleave with another request.
 * Without it, five parallel "add role" requests on a 2-role plan all passed the check. The lock lives in Redis, so waiting
 * requests don't hold database connections.
 */
export async function withUserLock<T>(userId: string, scope: string, fn: () => Promise<T>): Promise<T> {
  const key = `lock:${scope}:${userId}`;
  const token = randomUUID();
  const giveUpAt = Date.now() + 15_000;
  while (!(await redis.set(key, token, "PX", 60_000, "NX"))) {
    if (Date.now() > giveUpAt) throw conflict("Another change is still being saved. Try again in a moment.");
    await new Promise((r) => setTimeout(r, 40));
  }
  try {
    return await fn();
  } finally {
    await redis.eval(RELEASE, 1, key, token);
  }
}
