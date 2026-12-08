import { and, desc, eq, gte, lt } from "drizzle-orm";
import { db } from "../db/index.js";
import { companyResearch, jobs, resumes, userJobs, users, type User } from "../db/schema.js";
import { notFound, planLimit } from "../lib/errors.js";
import { isGenericCompany, normalizeCompany } from "../lib/text.js";
import { enqueueResearch, researchQueue } from "../queues.js";
import { AiKeyError, researchCompany } from "./ai.js";
import { resumeForRole } from "./search/index.js";
import { assertCanResearch, withUserLock } from "./usage.js";
import { resolveAccess } from "./userKeys.js";

const FRESH_DAYS = 30;

/**
 * Research is shared between a user's jobs at the same company. A name that doesn't identify a company ("Unknown",
 * "Post on X") gets a key of its own job, so one report is never shown for a different employer.
 */
export function researchKey(company: string, jobId: string) {
  const key = normalizeCompany(company);
  return isGenericCompany(key) ? `job:${jobId}` : key;
}

/** Returns this user's fresh report for the company, or queues a new one. */
export async function requestResearch(user: User, userJobId: string, force = false) {
  const [row] = await db
    .select({ uj: userJobs, job: jobs })
    .from(userJobs)
    .innerJoin(jobs, eq(jobs.id, userJobs.jobId))
    .where(and(eq(userJobs.id, userJobId), eq(userJobs.userId, user.id)))
    .limit(1);
  if (!row) throw notFound("Job");
  const key = researchKey(row.job.company, row.job.id);

  // One run at a time per user: a double-click reuses the first run instead of paying for two, and the monthly limit holds.
  return withUserLock(user.id, "research", async () => {
    // A run for this company that is still going is reused even when forced, so a double-click doesn't pay twice.
    const [running] = await db
      .select()
      .from(companyResearch)
      .where(and(eq(companyResearch.userId, user.id), eq(companyResearch.companyKey, key), eq(companyResearch.status, "pending")))
      .limit(1);
    if (running) return { research: running, cached: true };
    if (!force) {
      const [recent] = await db
        .select()
        .from(companyResearch)
        .where(
          and(
            eq(companyResearch.userId, user.id),
            eq(companyResearch.companyKey, key),
            gte(companyResearch.createdAt, new Date(Date.now() - FRESH_DAYS * 86_400_000)),
          ),
        )
        .orderBy(desc(companyResearch.createdAt))
        .limit(1);
      if (recent && recent.status !== "failed") return { research: recent, cached: true };
    }

    const access = await resolveAccess(user);
    if (!access.ai) throw planLimit("AI company research needs Pro, or your own AI API key. Add one on the API keys page.");
    await assertCanResearch(user, access.researchPerMonth);
    const [created] = await db
      .insert(companyResearch)
      .values({ userId: user.id, jobId: row.job.id, companyName: row.job.company, companyKey: key })
      .returning();
    await enqueueResearch(created!.id);
    return { research: created!, cached: false };
  });
}

/** Worker step: runs the research and stores the report. */
export async function runResearch(researchId: string, isFinalAttempt: boolean) {
  const [r] = await db.select().from(companyResearch).where(eq(companyResearch.id, researchId));
  if (!r || r.status === "ready") return;
  const [owner] = await db.select().from(users).where(eq(users.id, r.userId));
  const access = owner ? await resolveAccess(owner) : null;
  const aiKey = access?.ai;
  if (!aiKey) {
    await db
      .update(companyResearch)
      .set({ status: "failed", error: "AI isn't available on this account any more. Upgrade to Pro or add your own AI key." })
      .where(eq(companyResearch.id, r.id));
    return;
  }
  const [job] = r.jobId ? await db.select().from(jobs).where(eq(jobs.id, r.jobId)) : [];
  const [uj] = job
    ? await db
        .select()
        .from(userJobs)
        .where(and(eq(userJobs.userId, r.userId), eq(userJobs.jobId, job.id)))
    : [];
  const resume = uj?.roleId
    ? await resumeForRole(r.userId, uj.roleId)
    : (await db.select().from(resumes).where(eq(resumes.userId, r.userId)).limit(1))[0];
  try {
    const out = await researchCompany(
      {
        company: r.companyName,
        jobTitle: job?.title ?? "an open role",
        jobLocation: job?.location ?? null,
        jobDescription: job?.description ?? "",
        resumeText: resume?.textContent ?? null,
      },
      { key: aiKey, userId: r.userId },
    );
    await db
      .update(companyResearch)
      .set({ status: "ready", report: out.report, sources: out.sources, model: out.model, error: null })
      .where(eq(companyResearch.id, r.id));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // A rejected personal key won't fix itself, so fail now and don't retry.
    const permanent = err instanceof AiKeyError;
    if (isFinalAttempt || permanent) {
      await db
        .update(companyResearch)
        .set({ status: "failed", error: message.slice(0, 500) })
        .where(eq(companyResearch.id, r.id));
    }
    if (!permanent) throw err;
  }
}

/**
 * Marks research runs that can no longer finish as failed, so they stop counting as a cached report and the user can try again.
 * A run is stuck when it has been pending for an hour and its queue job is gone or has failed.
 */
export async function sweepStuckResearch(now = new Date()) {
  const cutoff = new Date(now.getTime() - 60 * 60_000);
  const old = await db
    .select({ id: companyResearch.id })
    .from(companyResearch)
    .where(and(eq(companyResearch.status, "pending"), lt(companyResearch.createdAt, cutoff)))
    .limit(1000);
  let failed = 0;
  for (const r of old) {
    const job = await researchQueue.getJob(`research-${r.id}`);
    const state = job ? await job.getState() : "missing";
    if (["waiting", "delayed", "active", "prioritized", "waiting-children"].includes(state)) continue;
    await db
      .update(companyResearch)
      .set({ status: "failed", error: "This research didn't finish. Try again." })
      .where(and(eq(companyResearch.id, r.id), eq(companyResearch.status, "pending")));
    failed++;
  }
  return { failed };
}
