import { Worker, type Job } from "bullmq";
import { and, eq } from "drizzle-orm";
import pino from "pino";
import { config, isProd } from "./config.js";
import { db, pool } from "./db/index.js";
import { autoApplyRules, facebookPages, jobRoles } from "./db/schema.js";
import { fetchPage } from "./services/facebook.js";
import {
  QUEUE,
  enqueueAutoApply,
  redis,
  schedulerQueue,
  type AutoApplyJobData,
  type FacebookJobData,
  type InboxJobData,
  type MailJobData,
  type ResearchJobData,
  type SearchJobData,
} from "./queues.js";
import { captureError } from "./lib/errorLog.js";
import { performSend } from "./services/applications.js";
import { checkInbox, InboxBusyError } from "./services/inbox.js";
import { runSchedulerTick } from "./services/scheduler.js";
import { runRule } from "./services/autoApply.js";
import { runResearch } from "./services/research.js";
import { searchForRole } from "./services/search/index.js";

const log = pino({
  level: config.LOG_LEVEL,
  transport: isProd ? undefined : { target: "pino-pretty", options: { translateTime: "HH:MM:ss", ignore: "pid,hostname" } },
});

const isFinal = (job: Job) => job.attemptsMade + 1 >= (job.opts.attempts ?? 1);

const workers = [
  new Worker<SearchJobData>(
    QUEUE.search,
    async (job) => {
      const [role] = await db.select().from(jobRoles).where(eq(jobRoles.id, job.data.roleId));
      if (!role) return { skipped: true };
      const result = await searchForRole(role, { ownKeysOnly: job.data.ownKeysOnly });
      await redis.set(`search-result:${role.id}`, JSON.stringify({ ...result, at: new Date().toISOString() }), "EX", 7 * 86_400);
      log.info({ role: role.title, found: result.found, added: result.added }, "search finished");
      const [rule] = await db
        .select({ id: autoApplyRules.id })
        .from(autoApplyRules)
        .where(and(eq(autoApplyRules.roleId, role.id), eq(autoApplyRules.active, true)));
      if (rule && result.added > 0) await enqueueAutoApply(rule.id);
      return result;
    },
    { connection: redis, concurrency: 3 },
  ),

  new Worker<MailJobData>(
    QUEUE.mail,
    (job) =>
      performSend(job.data.applicationId, isFinal(job), (msg, err) =>
        log.error({ application: job.data.applicationId, err: String(err) }, msg),
      ),
    {
      connection: redis,
      concurrency: 3,
      // Stay well under mailbox provider rate limits.
      limiter: { max: 20, duration: 60_000 },
    },
  ),

  new Worker<ResearchJobData>(QUEUE.research, (job) => runResearch(job.data.researchId, isFinal(job)), {
    connection: redis,
    concurrency: 2,
    lockDuration: 10 * 60_000,
  }),

  new Worker<AutoApplyJobData>(
    QUEUE.autoApply,
    async (job) => {
      const result = await runRule(job.data.ruleId);
      await redis.set(`rule-result:${job.data.ruleId}`, JSON.stringify({ ...result, at: new Date().toISOString() }), "EX", 7 * 86_400);
      log.info({ rule: job.data.ruleId, ...result }, "auto-apply finished");
      return result;
    },
    { connection: redis, concurrency: 2, lockDuration: 10 * 60_000 },
  ),

  new Worker<FacebookJobData>(
    QUEUE.facebook,
    async (job) => {
      const [page] = await db.select().from(facebookPages).where(eq(facebookPages.id, job.data.pageId));
      if (!page || !page.active) return { skipped: true };
      const result = await fetchPage(page);
      log.info({ page: page.name, ...result }, "facebook page fetched");
      return result;
    },
    { connection: redis, concurrency: 2 },
  ),

  new Worker<InboxJobData>(
    QUEUE.inbox,
    async (job) => {
      try {
        const result = await checkInbox(job.data.mailAccountId);
        if (result.found || result.error) log.info({ mailbox: job.data.mailAccountId, ...result }, "inbox checked");
        return result;
      } catch (err) {
        // A check started from the Connections page is already running; this one has nothing to add.
        if (err instanceof InboxBusyError) return { skipped: true };
        throw err;
      }
    },
    { connection: redis, concurrency: 3, lockDuration: 5 * 60_000 },
  ),

  /** Every 15 minutes: see services/scheduler.ts. */
  new Worker(QUEUE.scheduler, () => runSchedulerTick(log), { connection: redis }),
];

for (const w of workers) {
  w.on("failed", (job, err) => {
    log.warn({ queue: w.name, id: job?.id, attempt: job?.attemptsMade, err: err.message }, "job failed");
    // Only the last attempt is an error worth showing; earlier ones are retried.
    if (!job || job.attemptsMade >= (job.opts.attempts ?? 1)) void captureError(err, { source: "worker", where: w.name });
  });
  w.on("error", (err) => log.error({ queue: w.name, err: err.message }, "worker error"));
}

await schedulerQueue.upsertJobScheduler("search-due-roles", { every: 15 * 60_000 }, { name: "tick" });
log.info("Applora worker started");

const shutdown = async () => {
  log.info("worker shutting down");
  await Promise.all(workers.map((w) => w.close()));
  await pool.end();
  redis.disconnect();
  process.exit(0);
};
process.on("unhandledRejection", (err) => {
  log.error({ err: String(err) }, "unhandled rejection");
  void captureError(err, { source: "worker", where: "unhandledRejection" });
});
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
