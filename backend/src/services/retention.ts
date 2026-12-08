import { and, isNotNull, lt, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { appErrors, companyResearch, emailVerifications, jobs, passwordResets, sessions, sourcePosts, usageEvents } from "../db/schema.js";
import { redis } from "../queues.js";

const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);

/** How long each kind of data is kept. Anything the user can see on a page is kept as long as their account. */
export const RETENTION_DAYS = {
  /** Checked social posts that didn't become jobs. Posts that did are kept through their job. */
  checkedPosts: 90,
  /** Jobs nobody has saved, applied to or matched any more. */
  orphanJobs: 30,
  failedResearch: 30,
  usageEvents: 400,
  resolvedErrors: 90,
  usedTokens: 7,
};

/**
 * Deletes data that has no further use: expired sessions and links, old checked posts, jobs no user has, old usage
 * records and resolved errors. Runs at most once a day across all workers (guarded by a Redis key).
 */
export async function runRetention({ force = false } = {}) {
  const day = new Date().toISOString().slice(0, 10);
  if (!force && !(await redis.set(`retention:${day}`, "1", "EX", 2 * 86_400, "NX"))) return null;

  const count = async (q: Promise<unknown[]>) => (await q).length;
  const now = new Date();
  const result = {
    sessions: await count(db.delete(sessions).where(lt(sessions.expiresAt, now)).returning({ id: sessions.id })),
    passwordResets: await count(
      db
        .delete(passwordResets)
        .where(sql`${passwordResets.expiresAt} < ${now} or ${passwordResets.usedAt} < ${ago(RETENTION_DAYS.usedTokens)}`)
        .returning({ id: passwordResets.id }),
    ),
    emailVerifications: await count(
      db
        .delete(emailVerifications)
        .where(
          sql`${emailVerifications.expiresAt} < ${ago(RETENTION_DAYS.usedTokens)} or ${emailVerifications.usedAt} < ${ago(RETENTION_DAYS.usedTokens)}`,
        )
        .returning({ id: emailVerifications.id }),
    ),
    checkedPosts: await count(
      db
        .delete(sourcePosts)
        .where(and(lt(sourcePosts.createdAt, ago(RETENTION_DAYS.checkedPosts)), sql`${sourcePosts.verdict} <> 'added'`))
        .returning({ id: sourcePosts.id }),
    ),
    // A job no user has in their list and nobody applied to. Shared jobs come back if a search finds them again.
    orphanJobs: await count(
      db
        .delete(jobs)
        .where(
          and(
            lt(jobs.updatedAt, ago(RETENTION_DAYS.orphanJobs)),
            sql`not exists (select 1 from user_jobs uj where uj.job_id = ${jobs.id})`,
            sql`not exists (select 1 from applications a where a.job_id = ${jobs.id})`,
          ),
        )
        .returning({ id: jobs.id }),
    ),
    failedResearch: await count(
      db
        .delete(companyResearch)
        .where(and(sql`${companyResearch.status} = 'failed'`, lt(companyResearch.createdAt, ago(RETENTION_DAYS.failedResearch))))
        .returning({ id: companyResearch.id }),
    ),
    usageEvents: await count(
      db
        .delete(usageEvents)
        .where(lt(usageEvents.createdAt, ago(RETENTION_DAYS.usageEvents)))
        .returning({ id: usageEvents.id }),
    ),
    resolvedErrors: await count(
      db
        .delete(appErrors)
        .where(and(isNotNull(appErrors.resolvedAt), lt(appErrors.lastSeenAt, ago(RETENTION_DAYS.resolvedErrors))))
        .returning({ id: appErrors.id }),
    ),
  };
  return result;
}
