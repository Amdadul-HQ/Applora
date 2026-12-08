import { Queue, type JobsOptions } from "bullmq";
import { Redis } from "ioredis";
import { config } from "./config.js";

/** Shared Redis connection. BullMQ workers need maxRetriesPerRequest: null. */
export const redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });

const defaultJobOptions: JobsOptions = {
  attempts: 3,
  backoff: { type: "exponential", delay: 30_000 },
  removeOnComplete: { count: 1000 },
  removeOnFail: { count: 5000 },
};

export type SearchJobData = { roleId: string; ownKeysOnly?: boolean };
export type MailJobData = { applicationId: string };
export type ResearchJobData = { researchId: string };
export type AutoApplyJobData = { ruleId: string };
export type FacebookJobData = { pageId: string };
export type InboxJobData = { mailAccountId: string };

export const QUEUE = {
  search: "search",
  mail: "mail",
  research: "research",
  autoApply: "auto-apply",
  facebook: "facebook-pages",
  inbox: "inbox",
  scheduler: "scheduler",
} as const;

export const searchQueue = new Queue<SearchJobData>(QUEUE.search, { connection: redis, defaultJobOptions });
export const mailQueue = new Queue<MailJobData>(QUEUE.mail, { connection: redis, defaultJobOptions });
export const researchQueue = new Queue<ResearchJobData>(QUEUE.research, {
  connection: redis,
  defaultJobOptions: { ...defaultJobOptions, attempts: 2 },
});
export const autoApplyQueue = new Queue<AutoApplyJobData>(QUEUE.autoApply, { connection: redis, defaultJobOptions });
export const facebookQueue = new Queue<FacebookJobData>(QUEUE.facebook, {
  connection: redis,
  defaultJobOptions: { ...defaultJobOptions, attempts: 2 },
});
export const inboxQueue = new Queue<InboxJobData>(QUEUE.inbox, {
  connection: redis,
  defaultJobOptions: { ...defaultJobOptions, attempts: 1 },
});
export const schedulerQueue = new Queue(QUEUE.scheduler, {
  connection: redis,
  defaultJobOptions: { removeOnComplete: true, removeOnFail: { count: 100 } },
});

/**
 * Deduplication keeps the same role, rule or Page from being queued twice while one run is waiting or running. Once that
 * run finishes, a new one can be queued straight away. (The old minute-based job ids both let a backlog pile up the same
 * role every tick and silently dropped a second manual run in the same minute.)
 */
export const enqueueSearch = (roleId: string, opts: { ownKeysOnly?: boolean } = {}) =>
  searchQueue.add("search-role", { roleId, ownKeysOnly: opts.ownKeysOnly }, { deduplication: { id: `search-${roleId}` } });
/**
 * Each send gets its own job id, so a resend after a failure is never mistaken for a duplicate of the finished job.
 * Sending twice is still impossible: performSend only claims an application that is "queued".
 */
export const enqueueMail = (applicationId: string) =>
  mailQueue.add("send-application", { applicationId }, { jobId: `mail-${applicationId}-${Date.now()}` });
export const enqueueResearch = (researchId: string) =>
  researchQueue.add("research-company", { researchId }, { jobId: `research-${researchId}` });
export const enqueueAutoApply = (ruleId: string) => autoApplyQueue.add("run-rule", { ruleId }, { deduplication: { id: `auto-${ruleId}` } });
export const enqueueFacebookPage = (pageId: string) =>
  facebookQueue.add("fetch-page", { pageId }, { deduplication: { id: `fb-${pageId}` } });
export const enqueueInboxCheck = (mailAccountId: string) =>
  inboxQueue.add("check-inbox", { mailAccountId }, { deduplication: { id: `inbox-${mailAccountId}` } });
