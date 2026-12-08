import { and, asc, count, desc, eq, ilike, inArray, isNotNull, isNull, notInArray, or, sql } from "drizzle-orm";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { db } from "../db/index.js";
import { applicationEvents, applications, contacts, interviews, jobs, mailAccounts, mailReplies, resumes, userJobs } from "../db/schema.js";
import { requireAuth } from "../lib/auth.js";
import { badRequest, notFound } from "../lib/errors.js";
import { formatSalary } from "../lib/salary.js";
import { parse } from "../lib/validate.js";
import { createDraft, queueSend } from "../services/applications.js";
import { addManualApplication, CLOSED_STAGES, companyKey, logEvent, markApplied, setFollowUp, setStage, STAGES } from "../services/crm.js";

const STATUSES = ["draft", "queued", "sending", "sent", "failed"] as const;

export const applicationRoutes: FastifyPluginAsync = async (app) => {
  requireAuth(app);

  /**
   * Lists applications. `view=pipeline` is everything that went out (with a stage); `view=outbox` is drafts and emails
   * still being sent. Supports search, a stage filter, sorting and paging.
   */
  app.get("/api/applications", async (req) => {
    const q = parse(
      z.object({
        view: z.enum(["all", "pipeline", "outbox"]).default("all"),
        status: z.enum([...STATUSES, "all"]).default("all"),
        stage: z.enum([...STAGES, "open", "closed", "all"]).default("all"),
        q: z.string().trim().max(100).optional(),
        sort: z.enum(["updated", "applied", "follow_up"]).default("updated"),
        page: z.coerce.number().int().min(1).default(1),
        pageSize: z.coerce.number().int().min(1).max(500).default(50),
      }),
      req.query,
    );
    const userId = req.user!.id;
    const where = [eq(applications.userId, userId)];
    if (q.view === "pipeline") where.push(isNotNull(applications.stage));
    if (q.view === "outbox") where.push(isNull(applications.stage));
    if (q.status !== "all") where.push(eq(applications.status, q.status));
    if (q.stage === "open") where.push(isNotNull(applications.stage), notInArray(applications.stage, CLOSED_STAGES));
    else if (q.stage === "closed") where.push(inArray(applications.stage, CLOSED_STAGES));
    else if (q.stage !== "all") where.push(eq(applications.stage, q.stage));
    if (q.q) {
      const term = `%${q.q.replace(/[%_\\]/g, "")}%`;
      where.push(or(ilike(jobs.title, term), ilike(jobs.company, term), ilike(applications.toEmail, term))!);
    }
    const order =
      q.sort === "applied"
        ? [sql`${applications.sentAt} desc nulls last`]
        : q.sort === "follow_up"
          ? [sql`${applications.followUpAt} asc nulls last`]
          : [desc(applications.updatedAt)];
    const nextInterview = sql<string | null>`(select min(${interviews.startsAt}) from ${interviews}
      where ${interviews.applicationId} = ${applications.id} and ${interviews.startsAt} >= now())`;
    const [rows, [{ total } = { total: 0 }], stageCounts] = await Promise.all([
      db
        .select({
          a: applications,
          job: { id: jobs.id, title: jobs.title, company: jobs.company, location: jobs.location, applyUrl: jobs.applyUrl },
          userJobId: userJobs.id,
          resume: { id: resumes.id, label: resumes.label, fileName: resumes.fileName },
          mailbox: { id: mailAccounts.id, email: mailAccounts.email, provider: mailAccounts.provider },
          nextInterviewAt: nextInterview,
        })
        .from(applications)
        .innerJoin(jobs, eq(jobs.id, applications.jobId))
        .leftJoin(userJobs, and(eq(userJobs.jobId, applications.jobId), eq(userJobs.userId, applications.userId)))
        .leftJoin(resumes, eq(resumes.id, applications.resumeId))
        .leftJoin(mailAccounts, eq(mailAccounts.id, applications.mailAccountId))
        .where(and(...where))
        .orderBy(...order)
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize),
      db
        .select({ total: count() })
        .from(applications)
        .innerJoin(jobs, eq(jobs.id, applications.jobId))
        .where(and(...where)),
      db
        .select({ stage: applications.stage, status: applications.status, n: count() })
        .from(applications)
        .where(eq(applications.userId, userId))
        .groupBy(applications.stage, applications.status),
    ]);
    const counts: Record<string, number> = { outbox: 0 };
    for (const c of stageCounts) {
      if (c.stage) counts[c.stage] = (counts[c.stage] ?? 0) + c.n;
      else counts.outbox! += c.n;
    }
    return {
      items: rows.map((r) => ({
        ...r.a,
        job: r.job,
        userJobId: r.userJobId,
        resume: r.resume?.id ? r.resume : null,
        mailbox: r.mailbox?.id ? r.mailbox : null,
        nextInterviewAt: r.nextInterviewAt,
      })),
      total,
      page: q.page,
      pageSize: q.pageSize,
      counts,
    };
  });

  /** One application with its job, timeline, interviews and the contacts at that company. */
  app.get<{ Params: { id: string } }>("/api/applications/:id", async (req) => {
    const userId = req.user!.id;
    const [row] = await db
      .select({
        a: applications,
        job: jobs,
        userJobId: userJobs.id,
        resume: { id: resumes.id, label: resumes.label, fileName: resumes.fileName },
        mailbox: { id: mailAccounts.id, email: mailAccounts.email, provider: mailAccounts.provider },
      })
      .from(applications)
      .innerJoin(jobs, eq(jobs.id, applications.jobId))
      .leftJoin(userJobs, and(eq(userJobs.jobId, applications.jobId), eq(userJobs.userId, applications.userId)))
      .leftJoin(resumes, eq(resumes.id, applications.resumeId))
      .leftJoin(mailAccounts, eq(mailAccounts.id, applications.mailAccountId))
      .where(and(eq(applications.id, req.params.id), eq(applications.userId, userId)));
    if (!row) throw notFound("Application");
    const key = companyKey(row.job.company);
    const [events, upcoming, people, replies] = await Promise.all([
      db.select().from(applicationEvents).where(eq(applicationEvents.applicationId, row.a.id)).orderBy(asc(applicationEvents.createdAt)),
      db.select().from(interviews).where(eq(interviews.applicationId, row.a.id)).orderBy(asc(interviews.startsAt)),
      db
        .select()
        .from(contacts)
        .where(
          and(
            eq(contacts.userId, userId),
            key ? or(eq(contacts.applicationId, row.a.id), eq(contacts.companyKey, key)) : eq(contacts.applicationId, row.a.id),
          ),
        )
        .orderBy(asc(contacts.name)),
      db
        .select({
          id: mailReplies.id,
          kind: mailReplies.kind,
          fromEmail: mailReplies.fromEmail,
          fromName: mailReplies.fromName,
          subject: mailReplies.subject,
          text: mailReplies.text,
          receivedAt: mailReplies.receivedAt,
          readAt: mailReplies.readAt,
        })
        .from(mailReplies)
        .where(eq(mailReplies.applicationId, row.a.id))
        .orderBy(desc(mailReplies.receivedAt)),
    ]);
    return {
      application: {
        ...row.a,
        job: { id: row.job.id, title: row.job.title, company: row.job.company, location: row.job.location },
        userJobId: row.userJobId,
        resume: row.resume?.id ? row.resume : null,
        mailbox: row.mailbox?.id ? row.mailbox : null,
      },
      job: {
        id: row.job.id,
        title: row.job.title,
        company: row.job.company,
        location: row.job.location,
        url: row.job.url,
        applyUrl: row.job.applyUrl,
        salary: formatSalary(row.job.salaryMin, row.job.salaryMax, row.job.salaryCurrency, row.job.salaryPeriod),
        salaryEstimated: row.job.salaryEstimated,
        salaryMin: row.job.salaryMin,
        salaryMax: row.job.salaryMax,
        salaryCurrency: row.job.salaryCurrency,
        salaryPeriod: row.job.salaryPeriod,
        deadline: row.job.deadline,
      },
      companyKey: key,
      events,
      interviews: upcoming,
      contacts: people,
      replies,
    };
  });

  /** Marks this application's replies as read, once the user has seen them. */
  app.post<{ Params: { id: string } }>("/api/applications/:id/replies/read", async (req) => {
    await db
      .update(mailReplies)
      .set({ readAt: new Date() })
      .where(and(eq(mailReplies.applicationId, req.params.id), eq(mailReplies.userId, req.user!.id), isNull(mailReplies.readAt)));
    return { ok: true };
  });

  /** Moves an application along the pipeline, or sets when to follow it up. */
  app.patch<{ Params: { id: string } }>("/api/applications/:id/tracking", async (req) => {
    const body = parse(
      z.object({
        stage: z.enum(STAGES).optional(),
        followUpAt: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-15.")
          .nullable()
          .optional(),
      }),
      req.body,
    );
    let application = null;
    if (body.stage) application = await setStage(req.user!.id, req.params.id, body.stage);
    if (body.followUpAt !== undefined) {
      application = await setFollowUp(req.user!.id, req.params.id, body.followUpAt ? new Date(`${body.followUpAt}T09:00:00Z`) : null);
    }
    if (!application) throw badRequest("Nothing to change.");
    return { application };
  });

  app.post<{ Params: { id: string } }>("/api/applications/:id/notes", async (req, reply) => {
    const body = parse(z.object({ body: z.string().trim().min(1, "Write something first.").max(5000) }), req.body);
    const [own] = await db
      .select({ id: applications.id })
      .from(applications)
      .where(and(eq(applications.id, req.params.id), eq(applications.userId, req.user!.id)));
    if (!own) throw notFound("Application");
    await logEvent(req.user!.id, own.id, "note", body.body);
    await db.update(applications).set({ updatedAt: new Date() }).where(eq(applications.id, own.id));
    return reply.status(201).send({ ok: true });
  });

  /** Only notes can be deleted from a timeline; the rest is a record of what happened. */
  app.delete<{ Params: { id: string; eventId: string } }>("/api/applications/:id/notes/:eventId", async (req) => {
    if (!/^[0-9a-f-]{36}$/i.test(req.params.eventId)) throw notFound("Note");
    const [gone] = await db
      .delete(applicationEvents)
      .where(
        and(
          eq(applicationEvents.id, req.params.eventId),
          eq(applicationEvents.applicationId, req.params.id),
          eq(applicationEvents.userId, req.user!.id),
          eq(applicationEvents.type, "note"),
        ),
      )
      .returning();
    if (!gone) throw notFound("Note");
    return { ok: true };
  });

  /** "I applied on their site": records an application for a job in Applora. */
  app.post<{ Params: { id: string } }>("/api/jobs/:id/applied", async (req, reply) => {
    const body = parse(
      z.object({
        appliedAt: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional(),
        note: z.string().trim().max(5000).optional(),
      }),
      req.body ?? {},
    );
    const application = await markApplied(req.user!, req.params.id, {
      appliedAt: body.appliedAt ? new Date(`${body.appliedAt}T12:00:00Z`) : undefined,
      note: body.note,
    });
    return reply.status(201).send({ application });
  });

  /** An application for a job found somewhere else entirely, so the whole search lives in one place. */
  app.post("/api/applications/manual", async (req, reply) => {
    const body = parse(
      z.object({
        title: z.string().trim().min(2).max(200),
        company: z.string().trim().min(1).max(200),
        location: z.string().trim().max(200).nullable().optional(),
        url: z
          .string()
          .trim()
          .url()
          .max(2000)
          .refine((v) => /^https?:\/\//i.test(v), "Use a link that starts with http:// or https://.")
          .nullable()
          .optional(),
        appliedAt: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional(),
        stage: z.enum(STAGES).optional(),
        note: z.string().trim().max(5000).optional(),
      }),
      req.body,
    );
    const application = await addManualApplication(req.user!, {
      ...body,
      appliedAt: body.appliedAt ? new Date(`${body.appliedAt}T12:00:00Z`) : undefined,
    });
    return reply.status(201).send({ application });
  });

  app.post("/api/applications", async (req, reply) => {
    const body = parse(
      z.object({
        userJobId: z.string().uuid(),
        resumeId: z.string().uuid().nullable().optional(),
        mailAccountId: z.string().uuid().nullable().optional(),
        toEmail: z.string().trim().email().nullable().optional(),
        useAi: z.boolean().default(true),
      }),
      req.body,
    );
    const application = await createDraft(req.user!, body);
    return reply.status(201).send({ application });
  });

  app.patch<{ Params: { id: string } }>("/api/applications/:id", async (req) => {
    const body = parse(
      z.object({
        subject: z.string().trim().min(3).max(200).optional(),
        body: z.string().trim().min(20).max(10000).optional(),
        toEmail: z.string().trim().toLowerCase().email().optional(),
        resumeId: z.string().uuid().optional(),
        mailAccountId: z.string().uuid().optional(),
      }),
      req.body,
    );
    const [current] = await db
      .select()
      .from(applications)
      .where(and(eq(applications.id, req.params.id), eq(applications.userId, req.user!.id)));
    if (!current) throw notFound("Application");
    if (!["draft", "failed"].includes(current.status)) throw badRequest("Only drafts and failed applications can be edited.");
    if (Object.keys(body).length === 0) return { application: current };
    if (body.resumeId) {
      const [r] = await db
        .select()
        .from(resumes)
        .where(and(eq(resumes.id, body.resumeId), eq(resumes.userId, req.user!.id)));
      if (!r) throw notFound("CV");
    }
    if (body.mailAccountId) {
      const [m] = await db
        .select()
        .from(mailAccounts)
        .where(and(eq(mailAccounts.id, body.mailAccountId), eq(mailAccounts.userId, req.user!.id)));
      if (!m) throw notFound("Mailbox");
    }
    const [application] = await db.update(applications).set(body).where(eq(applications.id, current.id)).returning();
    return { application };
  });

  app.post("/api/applications/send", async (req) => {
    const body = parse(z.object({ ids: z.array(z.string().uuid()).min(1).max(100) }), req.body);
    const queued = await queueSend(req.user!, body.ids);
    if (queued === 0) throw badRequest("Nothing to send. Only drafts and failed applications can be sent.");
    return { queued };
  });

  app.delete<{ Params: { id: string } }>("/api/applications/:id", async (req) => {
    const [deleted] = await db
      .delete(applications)
      .where(
        and(
          eq(applications.id, req.params.id),
          eq(applications.userId, req.user!.id),
          // Emails that went out stay as a record; drafts, failed emails and applications made elsewhere can go.
          or(inArray(applications.status, ["draft", "failed"]), eq(applications.method, "external")),
        ),
      )
      .returning();
    if (!deleted) throw badRequest("Only drafts, failed emails and applications you added yourself can be deleted.");
    return { ok: true };
  });
};
