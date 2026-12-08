import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import {
  applicationEvents,
  applications,
  companyResearch,
  contacts,
  interviews,
  jobs,
  userJobs,
  users,
  type Application,
  type User,
} from "../db/schema.js";
import { appUrl } from "../lib/auth.js";
import { sha256 } from "../lib/crypto.js";
import { badRequest, conflict, notFound } from "../lib/errors.js";
import { isGenericCompany, normalizeCompany } from "../lib/text.js";
import { sendSystemMail } from "./systemMail.js";
import { fingerprintOf } from "./search/index.js";

export const STAGES = ["applied", "replied", "interviewing", "offer", "accepted", "rejected", "withdrawn"] as const;
export type Stage = (typeof STAGES)[number];
export const STAGE_LABEL: Record<Stage, string> = {
  applied: "Applied",
  replied: "Replied",
  interviewing: "Interviewing",
  offer: "Offer",
  accepted: "Accepted",
  rejected: "Rejected",
  withdrawn: "Withdrawn",
};
/** Stages after which nothing more is expected, so no follow-up reminder is sent. */
export const CLOSED_STAGES: Stage[] = ["accepted", "rejected", "withdrawn"];

/** Days after applying before the first follow-up reminder. */
export const FOLLOW_UP_DAYS = 7;
const DAY = 86_400_000;

export async function logEvent(
  userId: string,
  applicationId: string,
  type: (typeof applicationEvents.$inferInsert)["type"],
  body = "",
  meta: Record<string, unknown> = {},
) {
  await db.insert(applicationEvents).values({ userId, applicationId, type, body: body.slice(0, 5000), meta });
}

/**
 * Called once an application has gone out (sent by email, or applied elsewhere): it enters the pipeline as "applied"
 * with a follow-up date a week later, unless the user already set one.
 */
export async function enterPipeline(
  app: Pick<Application, "id" | "userId" | "stage" | "followUpAt" | "toEmail" | "method">,
  at = new Date(),
) {
  await db
    .update(applications)
    .set({
      stage: app.stage ?? "applied",
      stageChangedAt: app.stage ? undefined : at,
      followUpAt: app.followUpAt ?? new Date(at.getTime() + FOLLOW_UP_DAYS * DAY),
    })
    .where(eq(applications.id, app.id));
  await logEvent(app.userId, app.id, "sent", app.method === "email" ? `Sent to ${app.toEmail}` : "Applied outside Applora");
}

async function ownApplication(userId: string, id: string) {
  const [app] = await db
    .select()
    .from(applications)
    .where(and(eq(applications.id, id), eq(applications.userId, userId)));
  if (!app) throw notFound("Application");
  return app;
}

/** Moves an application to another stage and notes it on the timeline. Closed stages clear the follow-up date. */
export async function setStage(userId: string, id: string, stage: Stage) {
  const app = await ownApplication(userId, id);
  if (!app.stage) throw badRequest("This application hasn't gone out yet. Send it, or mark it as applied, first.");
  if (app.stage === stage) return app;
  const [updated] = await db
    .update(applications)
    .set({ stage, stageChangedAt: new Date(), ...(CLOSED_STAGES.includes(stage) ? { followUpAt: null } : {}) })
    .where(eq(applications.id, id))
    .returning();
  await logEvent(userId, id, "stage", `Moved from ${STAGE_LABEL[app.stage]} to ${STAGE_LABEL[stage]}`, { from: app.stage, to: stage });
  return updated!;
}

export async function setFollowUp(userId: string, id: string, at: Date | null) {
  await ownApplication(userId, id);
  const [updated] = await db
    .update(applications)
    .set({ followUpAt: at, followUpNotifiedAt: null })
    .where(eq(applications.id, id))
    .returning();
  await logEvent(userId, id, "follow_up", at ? `Follow-up set for ${at.toISOString().slice(0, 10)}` : "Follow-up cleared", { at });
  return updated!;
}

/**
 * Records that the user applied for a job somewhere else, such as the company's site. A draft or failed email for the
 * job becomes that record; an email that already went out can't be.
 */
export async function markApplied(user: User, userJobId: string, opts: { appliedAt?: Date; note?: string } = {}) {
  const [row] = await db
    .select({ uj: userJobs, job: jobs })
    .from(userJobs)
    .innerJoin(jobs, eq(jobs.id, userJobs.jobId))
    .where(and(eq(userJobs.id, userJobId), eq(userJobs.userId, user.id)));
  if (!row) throw notFound("Job");
  const at = opts.appliedAt ?? new Date();
  const [existing] = await db
    .select()
    .from(applications)
    .where(and(eq(applications.userId, user.id), eq(applications.jobId, row.job.id)));
  let app: Application;
  if (existing) {
    if (!["draft", "failed"].includes(existing.status)) throw conflict("You already applied for this job through Applora.");
    [app] = (await db
      .update(applications)
      .set({ method: "external", status: "sent", sentAt: at, error: null })
      .where(eq(applications.id, existing.id))
      .returning()) as [Application];
  } else {
    [app] = (await db
      .insert(applications)
      .values({ userId: user.id, jobId: row.job.id, method: "external", status: "sent", sentAt: at, toEmail: "", subject: "", body: "" })
      .returning()) as [Application];
    await logEvent(user.id, app.id, "created", "Added to your applications");
  }
  await db.update(userJobs).set({ status: "applied" }).where(eq(userJobs.id, row.uj.id));
  await enterPipeline(app, at);
  if (opts.note?.trim()) await logEvent(user.id, app.id, "note", opts.note.trim());
  return (await ownApplication(user.id, app.id))!;
}

/** Adds an application for a job found outside Applora: creates the job, then records it as applied. */
export async function addManualApplication(
  user: User,
  input: { title: string; company: string; location?: string | null; url?: string | null; appliedAt?: Date; stage?: Stage; note?: string },
) {
  const externalId = sha256(`${user.id}|manual-app|${input.url ?? ""}|${input.title}|${input.company}`).slice(0, 40);
  const values = {
    source: "manual" as const,
    externalId,
    title: input.title,
    company: input.company,
    location: input.location ?? null,
    remote: /remote/i.test(input.location ?? ""),
    description: "",
    url: input.url ?? null,
    applyUrl: input.url ?? null,
    via: input.url ? new URL(input.url).hostname.replace(/^www\./, "") : "Added by you",
    postedAt: null,
    importedBy: user.id,
  };
  const [job] = await db
    .insert(jobs)
    .values({ ...values, fingerprint: fingerprintOf(values) })
    .onConflictDoUpdate({ target: [jobs.source, jobs.externalId], set: { updatedAt: new Date() } })
    .returning();
  const [uj] = await db
    .insert(userJobs)
    .values({ userId: user.id, jobId: job!.id, status: "applied", matchScore: 0, matchReasons: [] })
    .onConflictDoUpdate({ target: [userJobs.userId, userJobs.jobId], set: { status: "applied" } })
    .returning();
  const app = await markApplied(user, uj!.id, { appliedAt: input.appliedAt, note: input.note });
  if (input.stage && input.stage !== "applied") return setStage(user.id, app.id, input.stage);
  return app;
}

// ---------------------------------------------------------------- companies

/** A stable id for a company page. Returns null for names that don't identify a company. */
export function companyKey(name: string): string | null {
  const key = normalizeCompany(name);
  return isGenericCompany(key) ? null : key;
}

/** Companies the user has jobs, applications or contacts at, with counts and the furthest stage reached. */
export async function listCompanies(userId: string) {
  const rows = await db
    .select({
      company: jobs.company,
      jobs: sql<number>`count(distinct ${userJobs.id})::int`,
      applications: sql<number>`count(distinct ${applications.id}) filter (where ${applications.stage} is not null)::int`,
      stages: sql<
        string[]
      >`coalesce(array_agg(distinct ${applications.stage}::text) filter (where ${applications.stage} is not null), '{}')`,
      lastActivity: sql<string>`max(greatest(${userJobs.updatedAt}, coalesce(${applications.updatedAt}, ${userJobs.updatedAt})))`,
    })
    .from(userJobs)
    .innerJoin(jobs, eq(jobs.id, userJobs.jobId))
    .leftJoin(applications, and(eq(applications.jobId, jobs.id), eq(applications.userId, userId)))
    .where(and(eq(userJobs.userId, userId), sql`${userJobs.status} <> 'hidden'`))
    .groupBy(jobs.company);
  const contactCounts = await db
    .select({ key: contacts.companyKey, name: sql<string>`max(${contacts.companyName})`, n: sql<number>`count(*)::int` })
    .from(contacts)
    .where(eq(contacts.userId, userId))
    .groupBy(contacts.companyKey);

  // Different spellings of one company ("Acme Ltd", "ACME") are merged by key.
  const byKey = new Map<
    string,
    { key: string; name: string; jobs: number; applications: number; contacts: number; stages: Set<string>; lastActivity: string | null }
  >();
  for (const r of rows) {
    const key = companyKey(r.company);
    if (!key) continue;
    const cur = byKey.get(key) ?? {
      key,
      name: r.company,
      jobs: 0,
      applications: 0,
      contacts: 0,
      stages: new Set<string>(),
      lastActivity: null,
    };
    cur.jobs += r.jobs;
    cur.applications += r.applications;
    for (const s of r.stages) cur.stages.add(s);
    if (!cur.lastActivity || (r.lastActivity && r.lastActivity > cur.lastActivity)) cur.lastActivity = r.lastActivity;
    byKey.set(key, cur);
  }
  for (const c of contactCounts) {
    const cur = byKey.get(c.key) ?? {
      key: c.key,
      name: c.name,
      jobs: 0,
      applications: 0,
      contacts: 0,
      stages: new Set<string>(),
      lastActivity: null,
    };
    cur.contacts = c.n;
    byKey.set(c.key, cur);
  }
  const furthest = (stages: Set<string>) => [...STAGES].reverse().find((s) => stages.has(s)) ?? null;
  return [...byKey.values()]
    .map((c) => ({
      key: c.key,
      name: c.name,
      jobs: c.jobs,
      applications: c.applications,
      contacts: c.contacts,
      furthestStage: furthest(c.stages),
      lastActivity: c.lastActivity,
    }))
    .sort((a, b) => b.applications - a.applications || (b.lastActivity ?? "").localeCompare(a.lastActivity ?? ""));
}

export async function companyDetail(userId: string, key: string) {
  const all = await db
    .select({ uj: userJobs, job: jobs, app: applications })
    .from(userJobs)
    .innerJoin(jobs, eq(jobs.id, userJobs.jobId))
    .leftJoin(applications, and(eq(applications.jobId, jobs.id), eq(applications.userId, userId)))
    .where(eq(userJobs.userId, userId))
    .orderBy(desc(userJobs.updatedAt));
  const here = all.filter((r) => companyKey(r.job.company) === key);
  const people = await db
    .select()
    .from(contacts)
    .where(and(eq(contacts.userId, userId), eq(contacts.companyKey, key)))
    .orderBy(asc(contacts.name));
  if (here.length === 0 && people.length === 0) throw notFound("Company");
  const [research] = await db
    .select()
    .from(companyResearch)
    .where(and(eq(companyResearch.userId, userId), eq(companyResearch.companyKey, key), eq(companyResearch.status, "ready")))
    .orderBy(desc(companyResearch.createdAt))
    .limit(1);
  return {
    key,
    name: here[0]?.job.company ?? people[0]!.companyName,
    jobs: here.map((r) => ({
      userJobId: r.uj.id,
      status: r.uj.status,
      matchScore: r.uj.matchScore,
      title: r.job.title,
      location: r.job.location,
      deadline: r.job.deadline,
      application: r.app ? { id: r.app.id, status: r.app.status, stage: r.app.stage, method: r.app.method, sentAt: r.app.sentAt } : null,
    })),
    contacts: people,
    research: research ? { id: research.id, createdAt: research.createdAt, report: research.report } : null,
  };
}

// ---------------------------------------------------------------- reminders

/**
 * Once a day per user at most: one email listing the applications due a follow-up and tomorrow's interviews.
 * Each item is reminded once; changing the follow-up date re-arms it.
 */
export async function sendReminderEmails(now = new Date()) {
  const due = await db
    .select({
      app: applications,
      job: { title: jobs.title, company: jobs.company },
      user: { id: users.id, email: users.email, name: users.name },
    })
    .from(applications)
    .innerJoin(jobs, eq(jobs.id, applications.jobId))
    .innerJoin(users, eq(users.id, applications.userId))
    .where(
      and(
        lte(applications.followUpAt, now),
        isNull(applications.followUpNotifiedAt),
        isNotNull(applications.stage),
        sql`${applications.stage} not in ('accepted', 'rejected', 'withdrawn')`,
        eq(users.emailReminders, true),
        isNotNull(users.emailVerifiedAt),
      ),
    )
    .limit(2000);
  const soon = await db
    .select({
      i: interviews,
      job: { title: jobs.title, company: jobs.company },
      user: { id: users.id, email: users.email, name: users.name },
    })
    .from(interviews)
    .innerJoin(applications, eq(applications.id, interviews.applicationId))
    .innerJoin(jobs, eq(jobs.id, applications.jobId))
    .innerJoin(users, eq(users.id, interviews.userId))
    .where(
      and(
        gte(interviews.startsAt, now),
        lte(interviews.startsAt, new Date(now.getTime() + DAY)),
        isNull(interviews.remindedAt),
        eq(users.emailReminders, true),
        isNotNull(users.emailVerifiedAt),
      ),
    )
    .limit(2000);

  type Digest = { email: string; name: string; followUps: string[]; interviews: string[]; appIds: string[]; interviewIds: string[] };
  const byUser = new Map<string, Digest>();
  const digest = (u: { id: string; email: string; name: string }) => {
    const d = byUser.get(u.id) ?? { email: u.email, name: u.name, followUps: [], interviews: [], appIds: [], interviewIds: [] };
    byUser.set(u.id, d);
    return d;
  };
  for (const r of due) {
    const d = digest(r.user);
    d.followUps.push(`- ${r.job.title} at ${r.job.company}: ${appUrl(`/applications/${r.app.id}`)}`);
    d.appIds.push(r.app.id);
  }
  for (const r of soon) {
    const d = digest(r.user);
    const when = r.i.startsAt.toISOString().replace("T", " ").slice(0, 16);
    d.interviews.push(`- ${when} UTC: ${r.job.title} at ${r.job.company}${r.i.location ? ` (${r.i.location})` : ""}`);
    d.interviewIds.push(r.i.id);
  }

  let sent = 0;
  for (const d of byUser.values()) {
    const parts = [`Hi ${d.name.replace(/\s+/g, " ").slice(0, 120)},`, ""];
    if (d.interviews.length) parts.push("Interviews in the next 24 hours:", ...d.interviews, "");
    if (d.followUps.length) parts.push("Time to follow up on these applications:", ...d.followUps, "");
    parts.push(`You can turn these emails off in Settings: ${appUrl("/settings")}`);
    try {
      await sendSystemMail(
        d.email,
        d.interviews.length
          ? "Your interviews and follow-ups for today"
          : `${d.followUps.length} application${d.followUps.length === 1 ? "" : "s"} to follow up on`,
        parts.join("\n"),
      );
    } catch {
      continue; // Try again on the next tick.
    }
    if (d.appIds.length) await db.update(applications).set({ followUpNotifiedAt: now }).where(inArray(applications.id, d.appIds));
    if (d.interviewIds.length) await db.update(interviews).set({ remindedAt: now }).where(inArray(interviews.id, d.interviewIds));
    sent++;
  }
  return { sent };
}

// ---------------------------------------------------------------- calendar

const icsText = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
const icsDate = (d: Date) =>
  d
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");

/** An .ics file for one interview, so it can be added to any calendar app. */
export function interviewIcs(
  i: { id: string; startsAt: Date; durationMinutes: number; location: string | null; notes: string; withWhom: string | null },
  job: { title: string; company: string },
) {
  const end = new Date(i.startsAt.getTime() + i.durationMinutes * 60_000);
  const description = [i.withWhom ? `With: ${i.withWhom}` : "", i.notes].filter(Boolean).join("\n");
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Applora//Interviews//EN",
    "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT",
    `UID:${i.id}@applora`,
    `DTSTAMP:${icsDate(new Date())}`,
    `DTSTART:${icsDate(i.startsAt)}`,
    `DTEND:${icsDate(end)}`,
    `SUMMARY:${icsText(`Interview: ${job.title} at ${job.company}`)}`,
    ...(i.location ? [`LOCATION:${icsText(i.location)}`] : []),
    ...(description ? [`DESCRIPTION:${icsText(description)}`] : []),
    "BEGIN:VALARM",
    "TRIGGER:-PT1H",
    "ACTION:DISPLAY",
    `DESCRIPTION:${icsText(`Interview at ${job.company}`)}`,
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
}
