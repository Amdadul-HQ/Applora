import { and, asc, count, desc, eq, gte, ilike, ne, or, sql, type SQL } from "drizzle-orm";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { db } from "../db/index.js";
import { applications, companyResearch, jobRoles, jobs, userJobs } from "../db/schema.js";
import { requireAuth } from "../lib/auth.js";
import { sha256 } from "../lib/crypto.js";
import { badRequest, notConfigured, notFound } from "../lib/errors.js";
import { MONTH_FIRST_COUNTRIES, extractDeadline } from "../lib/deadline.js";
import { parseSalary } from "../lib/salary.js";
import { researchKey } from "../services/research.js";
import { extractApplyEmail, safeEmail, safeHttpUrl } from "../lib/text.js";
import { simpleParsePost } from "../lib/postParse.js";
import { parse } from "../lib/validate.js";
import { AiKeyError, parseJobPost } from "../services/ai.js";
import { resolveAccess } from "../services/userKeys.js";
import { searchContextFor, storeAndScore } from "../services/search/index.js";
import { knownEmails, searchEmails } from "../services/emailFinder.js";
import { jobSummary, userJobRow } from "./serialize.js";

const ListQuery = z.object({
  roleId: z.string().uuid().optional(),
  status: z.enum(["new", "saved", "hidden", "applied", "all"]).default("all"),
  minScore: z.coerce.number().int().min(0).max(100).default(0),
  q: z.string().trim().max(100).optional(),
  hasEmail: z.enum(["true", "false"]).optional(),
  hasSalary: z.enum(["true", "false"]).optional(),
  remote: z.enum(["true", "false"]).optional(),
  /** Closed jobs (deadline passed) are hidden unless asked for, or already applied to. */
  closed: z.enum(["true", "false"]).optional(),
  sort: z.enum(["score", "date", "salary"]).default("score"),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
});

/** Links must be http(s): an Apply button must never run javascript: or open a data: or file: link. */
const httpUrl = z
  .string()
  .trim()
  .url()
  .max(2000)
  .refine((v) => /^https?:\/\//i.test(v), "Use a link that starts with http:// or https://.");

const isRealDate = (v: string) => {
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v);
};

const ImportBody = z.object({
  roleId: z.string().uuid(),
  url: httpUrl.nullable().optional(),
  text: z.string().trim().max(20000).optional(),
  title: z.string().trim().min(2).max(200),
  company: z.string().trim().min(1).max(200),
  location: z.string().trim().max(200).nullable().optional(),
  remote: z.boolean().default(false),
  description: z.string().trim().max(20000).default(""),
  applyEmail: z.string().trim().toLowerCase().email().nullable().optional(),
  applyUrl: httpUrl.nullable().optional(),
  salaryText: z.string().trim().max(200).nullable().optional(),
  deadline: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-10-30.")
    .refine(isRealDate, "That date doesn't exist.")
    .nullable()
    .optional(),
});

export const jobRoutes: FastifyPluginAsync = async (app) => {
  requireAuth(app);

  app.get("/api/jobs", async (req) => {
    const q = parse(ListQuery, req.query);
    const userId = req.user!.id;
    const where: SQL[] = [eq(userJobs.userId, userId), gte(userJobs.matchScore, q.minScore)];
    if (q.roleId) where.push(eq(userJobs.roleId, q.roleId));
    if (q.status === "all") where.push(ne(userJobs.status, "hidden"));
    else where.push(eq(userJobs.status, q.status));
    if (q.q) {
      const like = `%${q.q.replace(/[%_]/g, "")}%`;
      where.push(or(ilike(jobs.title, like), ilike(jobs.company, like), ilike(jobs.location, like))!);
    }
    if (q.hasEmail === "true") where.push(sql`${jobs.applyEmail} is not null`);
    if (q.hasSalary === "true") where.push(sql`(${jobs.salaryMin} is not null or ${jobs.salaryMax} is not null)`);
    if (q.remote === "true") where.push(eq(jobs.remote, true));
    if (q.closed !== "true") where.push(sql`(${jobs.deadline} is null or ${jobs.deadline} >= now() or ${userJobs.status} = 'applied')`);
    const order =
      q.sort === "date"
        ? [sql`${jobs.postedAt} desc nulls last`, desc(userJobs.createdAt)]
        : q.sort === "salary"
          ? [sql`coalesce(${jobs.salaryMax}, ${jobs.salaryMin}) desc nulls last`, desc(userJobs.matchScore)]
          : [desc(userJobs.matchScore), sql`${jobs.postedAt} desc nulls last`];

    const [total] = await db
      .select({ n: count() })
      .from(userJobs)
      .innerJoin(jobs, eq(jobs.id, userJobs.jobId))
      .where(and(...where));
    const rows = await db
      .select({ uj: userJobs, job: jobs, app: { id: applications.id, status: applications.status } })
      .from(userJobs)
      .innerJoin(jobs, eq(jobs.id, userJobs.jobId))
      .leftJoin(applications, and(eq(applications.jobId, jobs.id), eq(applications.userId, userId)))
      .where(and(...where))
      .orderBy(...order, asc(userJobs.id))
      .limit(q.pageSize)
      .offset((q.page - 1) * q.pageSize);
    return { items: rows.map((r) => userJobRow(r.uj, r.job, r.app)), total: total?.n ?? 0, page: q.page, pageSize: q.pageSize };
  });

  app.get<{ Params: { id: string } }>("/api/jobs/:id", async (req) => {
    const userId = req.user!.id;
    const [row] = await db
      .select({ uj: userJobs, job: jobs })
      .from(userJobs)
      .innerJoin(jobs, eq(jobs.id, userJobs.jobId))
      .where(and(eq(userJobs.id, req.params.id), eq(userJobs.userId, userId)));
    if (!row) throw notFound("Job");
    const [application] = await db
      .select()
      .from(applications)
      .where(and(eq(applications.userId, userId), eq(applications.jobId, row.job.id)));
    const [research] = await db
      .select()
      .from(companyResearch)
      .where(and(eq(companyResearch.userId, userId), eq(companyResearch.companyKey, researchKey(row.job.company, row.job.id))))
      .orderBy(desc(companyResearch.createdAt))
      .limit(1);
    const [role] = row.uj.roleId ? await db.select().from(jobRoles).where(eq(jobRoles.id, row.uj.roleId)) : [];
    return {
      ...userJobRow(row.uj, row.job, application),
      job: { ...jobSummary(row.job), description: row.job.description },
      role: role ? { id: role.id, title: role.title } : null,
      application: application ?? null,
      research: research ?? null,
    };
  });

  /** The user's job with its role's country, for the email finder. */
  const jobForEmails = async (userId: string, userJobId: string) => {
    const [row] = await db
      .select({ job: jobs, country: jobRoles.country })
      .from(userJobs)
      .innerJoin(jobs, eq(jobs.id, userJobs.jobId))
      .leftJoin(jobRoles, eq(jobRoles.id, userJobs.roleId))
      .where(and(eq(userJobs.id, userJobId), eq(userJobs.userId, userId)));
    if (!row) throw notFound("Job");
    return row;
  };

  /** Where an application could go: addresses from the post, saved contacts and earlier searches. Spends nothing. */
  app.get<{ Params: { id: string } }>("/api/jobs/:id/emails", async (req) => {
    const row = await jobForEmails(req.user!.id, req.params.id);
    return knownEmails(req.user!.id, row.job, await searchContextFor(req.user!));
  });

  /** Searches Google for the recruiter's or company's address (1–2 searches), then returns every address found. */
  app.post<{ Params: { id: string } }>("/api/jobs/:id/emails/search", async (req) => {
    const row = await jobForEmails(req.user!.id, req.params.id);
    const ctx = await searchContextFor(req.user!);
    const known = await knownEmails(req.user!.id, row.job, ctx);
    if (!known.canSearch) {
      throw notConfigured("Finding emails needs a Google search key (Serper or SerpApi) and a company name or website to search for.");
    }
    return searchEmails(req.user!.id, row.job, ctx, row.country ?? "us");
  });

  app.patch<{ Params: { id: string } }>("/api/jobs/:id", async (req) => {
    const body = parse(z.object({ status: z.enum(["new", "saved", "hidden", "applied"]) }), req.body);
    const [uj] = await db
      .update(userJobs)
      .set({ status: body.status })
      .where(and(eq(userJobs.id, req.params.id), eq(userJobs.userId, req.user!.id)))
      .returning();
    if (!uj) throw notFound("Job");
    return { ok: true, status: uj.status };
  });

  /** Reads a pasted Facebook, Instagram, LinkedIn or X post into job fields for the user to check. */
  app.post("/api/jobs/import/parse", { config: { rateLimit: { max: 20, timeWindow: "1 hour" } } }, async (req) => {
    const body = parse(z.object({ text: z.string().trim().min(20).max(20000), url: z.string().url().nullable().optional() }), req.body);
    // Without AI, or if the AI call fails, a simple parser prefills the form for the user to check.
    const simple = () => simpleParsePost(body.text);
    const access = await resolveAccess(req.user!);
    if (!access.ai) return { ai: false, job: simple(), reason: "no_ai" };
    try {
      const job = await parseJobPost(body.text, body.url ?? null, { key: access.ai, userId: req.user!.id });
      // Drop AI values the import form would reject, so the user isn't stuck with a field they can't see or fix.
      return {
        ai: true,
        job: {
          ...job,
          applyEmail: safeEmail(job.applyEmail),
          applyUrl: safeHttpUrl(job.applyUrl),
          deadline: job.deadline && /^\d{4}-\d{2}-\d{2}$/.test(job.deadline) && isRealDate(job.deadline) ? job.deadline : null,
        },
      };
    } catch (err) {
      req.log.warn({ err }, "AI post parsing failed, using the simple parser");
      return {
        ai: false,
        job: simple(),
        reason: err instanceof AiKeyError ? "key_invalid" : "ai_failed",
        message: err instanceof AiKeyError ? err.message : undefined,
      };
    }
  });

  app.post("/api/jobs/import", async (req, reply) => {
    const body = parse(ImportBody, req.body);
    const [role] = await db
      .select()
      .from(jobRoles)
      .where(and(eq(jobRoles.id, body.roleId), eq(jobRoles.userId, req.user!.id)));
    if (!role) throw badRequest("Pick one of your roles for this job.");
    const salary = parseSalary(body.salaryText ?? body.description);
    const description = body.description || body.text || "";
    const externalId = sha256(`${req.user!.id}|${body.url ?? ""}|${body.title}|${body.company}`).slice(0, 40);
    await storeAndScore(
      role,
      [
        {
          source: "manual",
          externalId,
          title: body.title,
          company: body.company,
          location: body.location ?? null,
          remote: body.remote,
          description,
          url: body.url ?? null,
          applyUrl: body.applyUrl ?? body.url ?? null,
          applyEmail: body.applyEmail ?? extractApplyEmail(description),
          salaryMin: salary?.min ?? null,
          salaryMax: salary?.max ?? null,
          salaryCurrency: salary?.currency ?? null,
          salaryPeriod: salary?.period ?? null,
          salaryEstimated: false,
          salaryText: body.salaryText ?? null,
          via: body.url ? new URL(body.url).hostname.replace(/^www\./, "") : "Imported",
          postedAt: new Date(),
          deadline: body.deadline
            ? new Date(`${body.deadline}T23:59:59Z`)
            : extractDeadline(`${description}\n${body.text ?? ""}`, new Date(), { monthFirst: MONTH_FIRST_COUNTRIES.has(role.country) }),
        },
      ],
      req.user!.id,
    );
    const [row] = await db
      .select({ id: userJobs.id })
      .from(userJobs)
      .innerJoin(jobs, eq(jobs.id, userJobs.jobId))
      .where(and(eq(userJobs.userId, req.user!.id), eq(jobs.source, "manual"), eq(jobs.externalId, externalId)));
    return reply.status(201).send({ id: row!.id });
  });
};
