import { expireSslPlans } from "./sslcommerz.js";
import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import type { Logger } from "pino";
import { config, features } from "../config.js";
import { db } from "../db/index.js";
import { autoApplyRules, facebookPages, jobRoles, mailAccounts, userApiKeys, users } from "../db/schema.js";
import { enqueueAutoApply, enqueueFacebookPage, enqueueInboxCheck, enqueueSearch } from "../queues.js";
import { sweepStuckApplications } from "./applications.js";
import { APPROVAL_MESSAGE } from "./facebook.js";
import { sendReminderEmails } from "./crm.js";
import { runRetention } from "./retention.js";
import { sweepStuckResearch } from "./research.js";
import { enabledProviders, providers, searchContextFor } from "./search/index.js";

const HOUR = 3_600_000;

/**
 * Every 15 minutes: queue the searches, Page fetches and auto-apply runs that are due.
 * Pro roles search every SEARCH_INTERVAL_HOURS on all providers. Free roles search daily on all providers, and every
 * SEARCH_INTERVAL_HOURS on the user's own keys only, if they saved any. The longest-waiting work goes first.
 */
export async function runSchedulerTick(log: Pick<Logger, "info" | "warn">) {
  const fastCutoff = new Date(Date.now() - config.SEARCH_INTERVAL_HOURS * HOUR);
  const dailyCutoff = new Date(Date.now() - 24 * HOUR);
  const hasOwnSearchKey = sql`exists (select 1 from ${userApiKeys} k where k.user_id = ${jobRoles.userId}
    and k.provider in ('serpapi', 'jsearch', 'adzuna') and k.status = 'ok')`;
  const freeSources = providers.some((p) => p.free && p.enabled({ keys: { serpapi: null, jsearch: null, adzuna: null } }));
  const stale = (col: typeof jobRoles.lastSearchedAt | typeof jobRoles.fullSearchedAt, cutoff: Date) => or(isNull(col), lt(col, cutoff));
  const due = await db
    .select({ id: jobRoles.id, userId: jobRoles.userId, plan: users.plan, full: jobRoles.fullSearchedAt })
    .from(jobRoles)
    .innerJoin(users, eq(users.id, jobRoles.userId))
    .where(
      and(
        eq(jobRoles.active, true),
        or(
          and(eq(users.plan, "pro"), stale(jobRoles.lastSearchedAt, fastCutoff)),
          and(eq(users.plan, "free"), stale(jobRoles.fullSearchedAt, dailyCutoff)),
          // Free roles also search every few hours when there is something free to search: their own keys or the
          // keyless remote sources. Those runs use only own keys and free sources (ownKeysOnly).
          and(eq(users.plan, "free"), stale(jobRoles.lastSearchedAt, fastCutoff), freeSources ? sql`true` : hasOwnSearchKey),
        ),
      ),
    )
    .orderBy(sql`coalesce(${jobRoles.lastSearchedAt}, 'epoch'::timestamptz) asc`)
    .limit(500);

  let queued = 0;
  const hasProviders = new Map<string, boolean>();
  for (const r of due) {
    try {
      if (!hasProviders.has(r.userId)) {
        hasProviders.set(r.userId, enabledProviders(await searchContextFor({ id: r.userId, plan: r.plan })).length > 0);
      }
      if (!hasProviders.get(r.userId)) {
        // Nothing to search with: note the check, so these roles don't fill the queue's 500 places on every tick.
        await db.update(jobRoles).set({ lastSearchedAt: new Date(), fullSearchedAt: new Date() }).where(eq(jobRoles.id, r.id));
        continue;
      }
      const fullDue = r.plan === "pro" || !r.full || r.full < dailyCutoff;
      await enqueueSearch(r.id, { ownKeysOnly: !fullDue });
      queued++;
    } catch (err) {
      // One user's broken key must not stop everyone else's searches.
      log.warn({ role: r.id, err: err instanceof Error ? err.message : String(err) }, "couldn't schedule a search");
    }
  }

  // Followed Facebook Pages: every 2 hours on Pro, every 12 hours on Free. Pages waiting for Meta approval are retried daily.
  if (features.facebookPages) {
    const pages = await db
      .select({ id: facebookPages.id, last: facebookPages.lastAttemptAt, err: facebookPages.lastError, plan: users.plan })
      .from(facebookPages)
      .innerJoin(users, eq(users.id, facebookPages.userId))
      .where(
        and(
          eq(facebookPages.active, true),
          or(isNull(facebookPages.lastAttemptAt), lt(facebookPages.lastAttemptAt, new Date(Date.now() - 2 * HOUR))),
        ),
      )
      .orderBy(sql`coalesce(${facebookPages.lastAttemptAt}, 'epoch'::timestamptz) asc`)
      .limit(1000);
    for (const p of pages) {
      const every = p.err === APPROVAL_MESSAGE ? 24 : p.plan === "pro" ? 2 : 12;
      if (!p.last || p.last.getTime() < Date.now() - every * HOUR) {
        await enqueueFacebookPage(p.id);
        queued++;
      }
    }
  }

  // Auto-apply rules also run once a day on their own, not only when a search finds something new. Jobs that waited
  // behind yesterday's daily limit, or came from Facebook or an import, get their turn.
  const rules = await db
    .select({ id: autoApplyRules.id })
    .from(autoApplyRules)
    .innerJoin(users, eq(users.id, autoApplyRules.userId))
    .where(
      and(
        eq(autoApplyRules.active, true),
        eq(users.plan, "pro"),
        or(isNull(autoApplyRules.lastRunAt), lt(autoApplyRules.lastRunAt, dailyCutoff)),
      ),
    )
    .limit(500);
  for (const r of rules) {
    await enqueueAutoApply(r.id);
    queued++;
  }

  // Inboxes of SMTP mailboxes with reply checking on: once per tick, so replies show up within about 15 minutes.
  const inboxes = await db
    .select({ id: mailAccounts.id })
    .from(mailAccounts)
    .where(
      and(
        eq(mailAccounts.inboxEnabled, true),
        or(isNull(mailAccounts.inboxCheckedAt), lt(mailAccounts.inboxCheckedAt, new Date(Date.now() - 10 * 60_000))),
      ),
    )
    .orderBy(sql`coalesce(${mailAccounts.inboxCheckedAt}, 'epoch'::timestamptz) asc`)
    .limit(2000);
  for (const m of inboxes) {
    await enqueueInboxCheck(m.id);
    queued++;
  }

  // Follow-up and interview reminder emails.
  const reminders = await sendReminderEmails().catch((err) => {
    log.warn({ err: err instanceof Error ? err.message : String(err) }, "reminder emails failed");
    return { sent: 0 };
  });
  if (reminders.sent) log.info(reminders, "reminder emails sent");

  // Once a day: delete expired sessions and links, old checked posts, orphaned jobs and old usage records.
  const retention = await runRetention().catch((err) => {
    log.warn({ err: err instanceof Error ? err.message : String(err) }, "retention cleanup failed");
    return null;
  });
  if (retention) log.info(retention, "retention cleanup");

  // Pro bought through SSLCommerz is paid time, not a subscription: move users back to Free when it runs out.
  const expiredPlans = await expireSslPlans().catch((err) => {
    log.warn({ err: err instanceof Error ? err.message : String(err) }, "ending expired SSLCommerz plans failed");
    return 0;
  });
  if (expiredPlans) log.info({ expiredPlans }, "SSLCommerz Pro time ended");

  // Repair sends and research runs left behind by a crash or a lost queue job.
  const swept = { ...(await sweepStuckApplications()), research: (await sweepStuckResearch()).failed };
  if (swept.interrupted || swept.requeued || swept.research) log.warn(swept, "repaired stuck work");
  log.info({ queued }, "scheduler tick");
  return { queued, swept };
}
