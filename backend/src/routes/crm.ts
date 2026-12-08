import { and, asc, eq, gte } from "drizzle-orm";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { db } from "../db/index.js";
import { applications, contacts, interviews, jobs } from "../db/schema.js";
import { requireAuth } from "../lib/auth.js";
import { badRequest, notFound } from "../lib/errors.js";
import { parse } from "../lib/validate.js";
import { companyDetail, companyKey, interviewIcs, listCompanies, logEvent, setStage } from "../services/crm.js";

const httpUrl = z
  .string()
  .trim()
  .url()
  .max(500)
  .refine((v) => /^https?:\/\//i.test(v), "Use a link that starts with http:// or https://.");

const InterviewBody = z.object({
  startsAt: z.string().datetime({ offset: true, message: "Pick a date and time." }),
  durationMinutes: z.number().int().min(5).max(600).default(60),
  kind: z.enum(["phone", "video", "onsite", "assessment", "other"]).default("video"),
  location: z.string().trim().max(500).nullable().optional(),
  withWhom: z.string().trim().max(200).nullable().optional(),
  notes: z.string().trim().max(5000).default(""),
});
const InterviewPatch = z
  .object({
    startsAt: InterviewBody.shape.startsAt,
    durationMinutes: z.number().int().min(5).max(600),
    kind: InterviewBody.shape.kind.unwrap(),
    location: z.string().trim().max(500).nullable(),
    withWhom: z.string().trim().max(200).nullable(),
    notes: z.string().trim().max(5000),
  })
  .partial();

const ContactFields = {
  name: z.string().trim().min(1).max(120),
  title: z.string().trim().max(120).nullable(),
  email: z.string().trim().toLowerCase().email().max(254).nullable(),
  phone: z.string().trim().max(40).nullable(),
  linkedinUrl: httpUrl.nullable(),
  notes: z.string().trim().max(5000),
};
const ContactBody = z.object({
  ...ContactFields,
  title: ContactFields.title.optional(),
  email: ContactFields.email.optional(),
  phone: ContactFields.phone.optional(),
  linkedinUrl: ContactFields.linkedinUrl.optional(),
  notes: ContactFields.notes.default(""),
  company: z.string().trim().min(1).max(200).optional(),
  applicationId: z.string().uuid().nullable().optional(),
});
const ContactPatch = z.object(ContactFields).partial();

export const crmRoutes: FastifyPluginAsync = async (app) => {
  requireAuth(app);

  const ownApp = async (userId: string, id: string) => {
    const [row] = await db
      .select({ a: applications, job: { title: jobs.title, company: jobs.company } })
      .from(applications)
      .innerJoin(jobs, eq(jobs.id, applications.jobId))
      .where(and(eq(applications.id, id), eq(applications.userId, userId)));
    if (!row) throw notFound("Application");
    return row;
  };
  const ownInterview = async (userId: string, id: string) => {
    const [row] = await db
      .select({ i: interviews, job: { title: jobs.title, company: jobs.company } })
      .from(interviews)
      .innerJoin(applications, eq(applications.id, interviews.applicationId))
      .innerJoin(jobs, eq(jobs.id, applications.jobId))
      .where(and(eq(interviews.id, id), eq(interviews.userId, userId)));
    if (!row) throw notFound("Interview");
    return row;
  };

  // ---------------------------------------------------------------- interviews

  app.get("/api/interviews", async (req) => {
    const q = parse(z.object({ upcoming: z.enum(["true", "false"]).default("true") }), req.query);
    const where = [eq(interviews.userId, req.user!.id)];
    if (q.upcoming === "true") where.push(gte(interviews.startsAt, new Date(Date.now() - 2 * 3_600_000)));
    const rows = await db
      .select({ i: interviews, job: { title: jobs.title, company: jobs.company } })
      .from(interviews)
      .innerJoin(applications, eq(applications.id, interviews.applicationId))
      .innerJoin(jobs, eq(jobs.id, applications.jobId))
      .where(and(...where))
      .orderBy(asc(interviews.startsAt))
      .limit(200);
    return { items: rows.map((r) => ({ ...r.i, job: r.job })) };
  });

  /** Scheduling an interview moves an application that was still "applied" or "replied" to "interviewing". */
  app.post<{ Params: { id: string } }>("/api/applications/:id/interviews", async (req, reply) => {
    const { a } = await ownApp(req.user!.id, req.params.id);
    if (!a.stage) throw badRequest("Send this application, or mark it as applied, before adding an interview.");
    const body = parse(InterviewBody, req.body);
    const [interview] = await db
      .insert(interviews)
      .values({ ...body, startsAt: new Date(body.startsAt), userId: req.user!.id, applicationId: a.id })
      .returning();
    await logEvent(req.user!.id, a.id, "interview", `Interview scheduled for ${body.startsAt.slice(0, 16).replace("T", " ")}`, {
      interviewId: interview!.id,
    });
    if (a.stage === "applied" || a.stage === "replied") await setStage(req.user!.id, a.id, "interviewing");
    return reply.status(201).send({ interview });
  });

  app.patch<{ Params: { id: string } }>("/api/interviews/:id", async (req) => {
    await ownInterview(req.user!.id, req.params.id);
    const body = parse(InterviewPatch, req.body);
    if (Object.keys(body).length === 0) throw badRequest("Nothing to change.");
    const [interview] = await db
      .update(interviews)
      .set({ ...body, startsAt: body.startsAt ? new Date(body.startsAt) : undefined, ...(body.startsAt ? { remindedAt: null } : {}) })
      .where(eq(interviews.id, req.params.id))
      .returning();
    return { interview };
  });

  app.delete<{ Params: { id: string } }>("/api/interviews/:id", async (req) => {
    await ownInterview(req.user!.id, req.params.id);
    await db.delete(interviews).where(eq(interviews.id, req.params.id));
    return { ok: true };
  });

  /** Download for any calendar app (Google Calendar, Outlook, Apple Calendar). */
  app.get<{ Params: { id: string } }>("/api/interviews/:id/calendar.ics", async (req, reply) => {
    const { i, job } = await ownInterview(req.user!.id, req.params.id);
    const slug = `${job.company}-interview`
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .slice(0, 60);
    return reply
      .header("Content-Type", "text/calendar; charset=utf-8")
      .header("Content-Disposition", `attachment; filename="${slug}.ics"`)
      .send(interviewIcs(i, job));
  });

  // ---------------------------------------------------------------- contacts

  app.get("/api/contacts", async (req) => {
    const q = parse(z.object({ company: z.string().max(200).optional() }), req.query);
    const where = [eq(contacts.userId, req.user!.id)];
    if (q.company) where.push(eq(contacts.companyKey, q.company));
    const rows = await db
      .select()
      .from(contacts)
      .where(and(...where))
      .orderBy(asc(contacts.companyName), asc(contacts.name))
      .limit(1000);
    return { items: rows };
  });

  /** A contact belongs to a company: given directly, or taken from the application it's added to. */
  app.post("/api/contacts", async (req, reply) => {
    const body = parse(ContactBody, req.body);
    let company = body.company ?? null;
    let applicationId: string | null = null;
    if (body.applicationId) {
      const { a, job } = await ownApp(req.user!.id, body.applicationId);
      company ??= job.company;
      applicationId = a.id;
    }
    if (!company) throw badRequest("Which company does this person work at?");
    const key = companyKey(company) ?? `contact:${company.toLowerCase().slice(0, 100)}`;
    const { company: _c, applicationId: _a, ...fields } = body;
    const [contact] = await db
      .insert(contacts)
      .values({ ...fields, userId: req.user!.id, companyKey: key, companyName: company, applicationId })
      .returning();
    if (applicationId)
      await logEvent(req.user!.id, applicationId, "contact", `Added ${body.name}${body.title ? `, ${body.title}` : ""}`, {
        contactId: contact!.id,
      });
    return reply.status(201).send({ contact });
  });

  app.patch<{ Params: { id: string } }>("/api/contacts/:id", async (req) => {
    const body = parse(ContactPatch, req.body);
    if (Object.keys(body).length === 0) throw badRequest("Nothing to change.");
    const [contact] = await db
      .update(contacts)
      .set(body)
      .where(and(eq(contacts.id, req.params.id), eq(contacts.userId, req.user!.id)))
      .returning();
    if (!contact) throw notFound("Contact");
    return { contact };
  });

  app.delete<{ Params: { id: string } }>("/api/contacts/:id", async (req) => {
    const [gone] = await db
      .delete(contacts)
      .where(and(eq(contacts.id, req.params.id), eq(contacts.userId, req.user!.id)))
      .returning();
    if (!gone) throw notFound("Contact");
    return { ok: true };
  });

  // ---------------------------------------------------------------- companies

  app.get("/api/companies", async (req) => ({ items: await listCompanies(req.user!.id) }));

  app.get<{ Params: { key: string } }>("/api/companies/:key", async (req) => {
    const key = decodeURIComponent(req.params.key).slice(0, 200);
    return companyDetail(req.user!.id, key);
  });
};
