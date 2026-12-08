import { and, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { applications, jobs, mailAccounts, resumes, userJobs, users, type Application, type User } from "../db/schema.js";
import { badRequest, conflict, notFound } from "../lib/errors.js";
import { startOfDay } from "../lib/plans.js";
import { storage } from "../lib/storage.js";
import { tokenize } from "../lib/text.js";
import { enqueueMail, mailQueue } from "../queues.js";
import { draftApplicationEmail, templateEmail } from "./ai.js";
import { PermanentMailError, sendMail, smtpErrorMessage } from "./mail.js";
import { resumeForRole } from "./search/index.js";
import { enterPipeline, logEvent } from "./crm.js";
import { assertCanSend, withUserLock } from "./usage.js";
import { resolveAccess } from "./userKeys.js";

export type DraftOptions = {
  userJobId: string;
  resumeId?: string | null;
  mailAccountId?: string | null;
  toEmail?: string | null;
  useAi?: boolean;
  origin?: "manual" | "auto";
  ruleId?: string | null;
};

async function defaultMailAccount(userId: string) {
  const [acc] = await db
    .select()
    .from(mailAccounts)
    .where(eq(mailAccounts.userId, userId))
    .orderBy(sql`${mailAccounts.isDefault} desc, ${mailAccounts.createdAt} asc`)
    .limit(1);
  return acc ?? null;
}

/** Skills from the CV that also appear in the job, used by the plain template email. */
function highlights(resumeText: string, jobText: string): string[] {
  const job = new Set(tokenize(jobText));
  const known: Record<string, string> = {
    react: "React",
    typescript: "TypeScript",
    "node.js": "Node.js",
    python: "Python",
    sql: "SQL",
    aws: "AWS",
    figma: "Figma",
    java: "Java",
    kubernetes: "Kubernetes",
    marketing: "marketing",
    seo: "SEO",
    sales: "sales",
    excel: "Excel",
    analytics: "analytics",
    "next.js": "Next.js",
    docker: "Docker",
    flutter: "Flutter",
    graphql: "GraphQL",
    storybook: "Storybook",
    accessibility: "accessibility",
    wordpress: "WordPress",
  };
  const cv = new Set(tokenize(resumeText));
  return Object.keys(known)
    .filter((k) => cv.has(k) && job.has(k))
    .map((k) => known[k]!);
}

export async function createDraft(user: User, opts: DraftOptions): Promise<Application> {
  const [row] = await db
    .select({ uj: userJobs, job: jobs })
    .from(userJobs)
    .innerJoin(jobs, eq(jobs.id, userJobs.jobId))
    .where(and(eq(userJobs.id, opts.userJobId), eq(userJobs.userId, user.id)))
    .limit(1);
  if (!row) throw notFound("Job");

  const [existing] = await db
    .select()
    .from(applications)
    .where(and(eq(applications.userId, user.id), eq(applications.jobId, row.job.id)))
    .limit(1);
  if (existing) throw conflict("You already have an application for this job.");
  // The same posting listed by another source counts too, so the employer never gets two applications.
  if (row.job.fingerprint) {
    const [twin] = await db
      .select({ id: applications.id })
      .from(applications)
      .innerJoin(jobs, eq(jobs.id, applications.jobId))
      .where(and(eq(applications.userId, user.id), eq(jobs.fingerprint, row.job.fingerprint)))
      .limit(1);
    if (twin) throw conflict("You already have an application for this posting, found through another job site.");
  }

  const toEmail = (opts.toEmail ?? row.job.applyEmail ?? "").trim().toLowerCase();
  if (!toEmail) throw badRequest("This posting has no application email. Add the recipient address, or apply on the company's site.");

  const resume = opts.resumeId
    ? (
        await db
          .select()
          .from(resumes)
          .where(and(eq(resumes.id, opts.resumeId), eq(resumes.userId, user.id)))
          .limit(1)
      )[0]
    : row.uj.roleId
      ? await resumeForRole(user.id, row.uj.roleId)
      : (await db.select().from(resumes).where(eq(resumes.userId, user.id)).limit(1))[0];
  if (!resume) throw badRequest("Upload a CV before applying.");

  const account = opts.mailAccountId
    ? (
        await db
          .select()
          .from(mailAccounts)
          .where(and(eq(mailAccounts.id, opts.mailAccountId), eq(mailAccounts.userId, user.id)))
          .limit(1)
      )[0]
    : await defaultMailAccount(user.id);
  if (!account) throw badRequest("Connect a mailbox before applying.");

  const input = {
    candidateName: user.name,
    candidateEmail: account.email,
    jobTitle: row.job.title,
    company: row.job.company,
    jobDescription: row.job.description,
    resumeText: resume.textContent,
  };
  const access = await resolveAccess(user);
  const aiKey = access.aiEmails ? access.ai : null;
  let email: { subject: string; body: string };
  if ((opts.useAi ?? true) && aiKey) {
    try {
      email = await draftApplicationEmail(input, { key: aiKey, userId: user.id });
    } catch {
      email = templateEmail({ ...input, highlights: highlights(resume.textContent, row.job.description) });
    }
  } else {
    email = templateEmail({ ...input, highlights: highlights(resume.textContent, row.job.description) });
  }

  const [app] = await db
    .insert(applications)
    .values({
      userId: user.id,
      jobId: row.job.id,
      resumeId: resume.id,
      mailAccountId: account.id,
      ruleId: opts.ruleId ?? null,
      origin: opts.origin ?? "manual",
      toEmail,
      subject: email.subject,
      body: email.body,
    })
    .returning();
  await logEvent(user.id, app!.id, "created", opts.origin === "auto" ? "Draft written by auto-apply" : "Draft written");
  return app!;
}

/** Moves drafts to the send queue after checking the monthly limit. */
export async function queueSend(user: User, ids: string[]): Promise<number> {
  // Under a lock, so parallel "send" requests can't each pass the monthly limit check.
  return withUserLock(user.id, "send", () => queueSendLocked(user, ids));
}

async function queueSendLocked(user: User, ids: string[]): Promise<number> {
  const drafts = await db
    .select()
    .from(applications)
    .where(and(eq(applications.userId, user.id), inArray(applications.id, ids), inArray(applications.status, ["draft", "failed"])));
  if (drafts.length === 0) return 0;
  for (const d of drafts) {
    if (!d.mailAccountId)
      throw badRequest(
        `"${d.subject}" has no mailbox, because the one it used was disconnected. Open it and pick a mailbox before sending.`,
      );
    if (!d.resumeId)
      throw badRequest(`"${d.subject}" has no CV attached, because the one it used was deleted. Open it and pick a CV before sending.`);
  }
  await assertCanSend(user, drafts.length);
  await db
    .update(applications)
    .set({ status: "queued", error: null })
    .where(
      inArray(
        applications.id,
        drafts.map((d) => d.id),
      ),
    );
  for (const d of drafts) await enqueueMail(d.id);
  return drafts.length;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Retries a database write a few times. Used after an email has gone out, when throwing would make the queue send it again. */
async function persist(write: () => Promise<unknown>, tries = 4) {
  for (let i = 1; ; i++) {
    try {
      return await write();
    } catch (err) {
      if (i >= tries) throw err;
      await sleep(500 * i);
    }
  }
}

/**
 * Called by the mail worker. Safe to retry: only a queued application is sent.
 * Once the mailbox accepts the email, nothing here throws, so the queue never sends it a second time.
 */
export async function performSend(applicationId: string, isFinalAttempt: boolean, log?: (msg: string, err: unknown) => void) {
  const claimed = await db
    .update(applications)
    .set({ status: "sending" })
    .where(and(eq(applications.id, applicationId), eq(applications.status, "queued")))
    .returning();
  const app = claimed[0];
  if (!app) return { skipped: true };

  let messageId: string | null;
  let accountId: string;
  try {
    const [user] = await db.select().from(users).where(eq(users.id, app.userId));
    const [account] = app.mailAccountId ? await db.select().from(mailAccounts).where(eq(mailAccounts.id, app.mailAccountId)) : [];
    if (!user || !account)
      throw new PermanentMailError("The mailbox for this application was disconnected. Pick a mailbox and send again.");
    const [resume] = app.resumeId ? await db.select().from(resumes).where(eq(resumes.id, app.resumeId)) : [];
    if (!resume) throw new PermanentMailError("The CV for this application was deleted. Pick a CV and send again.");
    const attachments = [{ filename: resume.fileName, content: await storage.get(resume.storageKey), contentType: resume.mimeType }];
    accountId = account.id;

    messageId = await sendMail(account, {
      fromName: user.name,
      to: app.toEmail,
      replyTo: account.email,
      subject: app.subject,
      text: app.body,
      attachments,
    });
  } catch (err) {
    const permanent = err instanceof PermanentMailError;
    // SMTP errors can quote the server's reply; keep only what kind of failure it was.
    const smtpFailure = !permanent && typeof (err as { code?: unknown })?.code === "string";
    const message = smtpFailure ? smtpErrorMessage(err) : err instanceof Error ? err.message : String(err);
    await db
      .update(applications)
      .set({ status: permanent || isFinalAttempt ? "failed" : "queued", error: message.slice(0, 500) })
      .where(eq(applications.id, app.id));
    if (permanent && app.mailAccountId) {
      await db
        .update(mailAccounts)
        .set({ lastError: message.slice(0, 500) })
        .where(eq(mailAccounts.id, app.mailAccountId));
    }
    if (permanent) return { failed: true, error: message };
    throw err;
  }

  // The email is out. Record it, but never throw from here: a retry would send it again.
  // If the status can't be saved, the row stays "sending" and the stuck-send sweeper marks it for the user to check.
  try {
    await persist(() =>
      db.update(applications).set({ status: "sent", sentAt: new Date(), messageId, error: null }).where(eq(applications.id, app.id)),
    );
  } catch (err) {
    log?.("sent, but couldn't save the sent status", err);
    return { sent: true, recorded: false };
  }
  try {
    await db
      .update(userJobs)
      .set({ status: "applied" })
      .where(and(eq(userJobs.userId, app.userId), eq(userJobs.jobId, app.jobId)));
    await db.update(mailAccounts).set({ lastError: null }).where(eq(mailAccounts.id, accountId));
    await enterPipeline(app);
  } catch (err) {
    log?.("sent, but couldn't update the job status", err);
  }
  return { sent: true };
}

/** Minutes after which a send or research run is treated as stuck. */
export const STUCK_SENDING_MINUTES = 20;
export const STUCK_QUEUED_MINUTES = 30;

/**
 * Repairs applications left behind by a crash or a lost queue job.
 * "sending" too long: the email may or may not have gone, so it is marked failed with a note to check the Sent folder (never resent automatically).
 * "queued" too long: the queue job was lost, so it is queued again. A duplicate job is harmless because sending needs the "queued" claim.
 */
export async function sweepStuckApplications(now = new Date()) {
  const sendingCutoff = new Date(now.getTime() - STUCK_SENDING_MINUTES * 60_000);
  const queuedCutoff = new Date(now.getTime() - STUCK_QUEUED_MINUTES * 60_000);
  const interrupted = await db
    .update(applications)
    .set({ status: "failed", error: "Sending was interrupted. Check your Sent folder before sending again, it may already have gone out." })
    .where(and(eq(applications.status, "sending"), lt(applications.updatedAt, sendingCutoff)))
    .returning({ id: applications.id });
  const old = await db
    .select({ id: applications.id })
    .from(applications)
    .where(and(eq(applications.status, "queued"), lt(applications.updatedAt, queuedCutoff)))
    .limit(1000);
  if (old.length === 0) return { interrupted: interrupted.length, requeued: 0 };
  // Rows still waiting behind a long queue are fine; only those with no pending job were lost.
  const pending = await mailQueue.getJobs(["waiting", "delayed", "active", "prioritized", "waiting-children"], 0, 10_000);
  const waiting = new Set(pending.map((j) => j?.data?.applicationId));
  const lost = old.filter((a) => !waiting.has(a.id));
  for (const a of lost) {
    await db.update(applications).set({ error: null }).where(eq(applications.id, a.id));
    await enqueueMail(a.id);
  }
  return { interrupted: interrupted.length, requeued: lost.length };
}

export async function sentToday(userId: string, ruleId: string) {
  const rows = await db
    .select({ id: applications.id })
    .from(applications)
    .where(and(eq(applications.userId, userId), eq(applications.ruleId, ruleId), gte(applications.createdAt, startOfDay())));
  return rows.length;
}
