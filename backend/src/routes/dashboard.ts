import { and, asc, count, desc, eq, gte, isNotNull, isNull, lte, ne, sql } from "drizzle-orm";
import type { FastifyPluginAsync } from "fastify";
import { db } from "../db/index.js";
import { applications, interviews, jobRoles, jobs, mailReplies, userJobs } from "../db/schema.js";
import { requireAuth } from "../lib/auth.js";
import { userJobRow } from "./serialize.js";

export const dashboardRoutes: FastifyPluginAsync = async (app) => {
  requireAuth(app);
  app.get("/api/dashboard", async (req) => {
    const userId = req.user!.id;
    const [jobStats] = await db
      .select({
        total: count(),
        fresh: sql<number>`count(*) filter (where ${userJobs.status} = 'new')::int`,
        strong: sql<number>`count(*) filter (where ${userJobs.matchScore} >= 75)::int`,
        avg: sql<number>`coalesce(round(avg(${userJobs.matchScore})), 0)::int`,
      })
      .from(userJobs)
      .where(and(eq(userJobs.userId, userId), ne(userJobs.status, "hidden")));
    const byStatus = await db
      .select({ status: applications.status, n: count() })
      .from(applications)
      .where(eq(applications.userId, userId))
      .groupBy(applications.status);
    const top = await db
      .select({ uj: userJobs, job: jobs, app: { id: applications.id, status: applications.status } })
      .from(userJobs)
      .innerJoin(jobs, eq(jobs.id, userJobs.jobId))
      .leftJoin(applications, and(eq(applications.jobId, jobs.id), eq(applications.userId, userId)))
      .where(and(eq(userJobs.userId, userId), eq(userJobs.status, "new"), sql`(${jobs.deadline} is null or ${jobs.deadline} >= now())`))
      .orderBy(desc(userJobs.matchScore))
      .limit(5);
    const recent = await db
      .select({ a: applications, job: { title: jobs.title, company: jobs.company } })
      .from(applications)
      .innerJoin(jobs, eq(jobs.id, applications.jobId))
      .where(eq(applications.userId, userId))
      .orderBy(desc(applications.updatedAt))
      .limit(6);
    // The job-search CRM at a glance: where applications stand, what needs a follow-up, and what's coming up.
    const byStage = await db
      .select({ stage: applications.stage, n: count() })
      .from(applications)
      .where(and(eq(applications.userId, userId), isNotNull(applications.stage)))
      .groupBy(applications.stage);
    const followUps = await db
      .select({
        id: applications.id,
        followUpAt: applications.followUpAt,
        stage: applications.stage,
        job: { title: jobs.title, company: jobs.company },
      })
      .from(applications)
      .innerJoin(jobs, eq(jobs.id, applications.jobId))
      .where(
        and(
          eq(applications.userId, userId),
          lte(applications.followUpAt, new Date(Date.now() + 86_400_000)),
          sql`${applications.stage} not in ('accepted', 'rejected', 'withdrawn')`,
        ),
      )
      .orderBy(asc(applications.followUpAt))
      .limit(8);
    const upcoming = await db
      .select({
        id: interviews.id,
        applicationId: interviews.applicationId,
        startsAt: interviews.startsAt,
        kind: interviews.kind,
        job: { title: jobs.title, company: jobs.company },
      })
      .from(interviews)
      .innerJoin(applications, eq(applications.id, interviews.applicationId))
      .innerJoin(jobs, eq(jobs.id, applications.jobId))
      .where(and(eq(interviews.userId, userId), gte(interviews.startsAt, new Date(Date.now() - 3_600_000))))
      .orderBy(asc(interviews.startsAt))
      .limit(5);
    // Replies found in the user's inbox that they haven't opened yet.
    const newReplies = await db
      .select({
        id: mailReplies.id,
        applicationId: mailReplies.applicationId,
        kind: mailReplies.kind,
        fromEmail: mailReplies.fromEmail,
        fromName: mailReplies.fromName,
        subject: mailReplies.subject,
        receivedAt: mailReplies.receivedAt,
        job: { title: jobs.title, company: jobs.company },
      })
      .from(mailReplies)
      .innerJoin(applications, eq(applications.id, mailReplies.applicationId))
      .innerJoin(jobs, eq(jobs.id, applications.jobId))
      .where(and(eq(mailReplies.userId, userId), isNull(mailReplies.readAt)))
      .orderBy(desc(mailReplies.receivedAt))
      .limit(6);
    const pipeline = Object.fromEntries(byStage.map((s) => [s.stage!, s.n])) as Record<string, number>;
    const out = Object.values(pipeline).reduce((a, b) => a + b, 0);
    const heardBack = out - (pipeline.applied ?? 0) - (pipeline.withdrawn ?? 0);

    const roles = await db
      .select({ id: jobRoles.id, title: jobRoles.title, lastSearchedAt: jobRoles.lastSearchedAt, active: jobRoles.active })
      .from(jobRoles)
      .where(eq(jobRoles.userId, userId));
    return {
      jobs: jobStats ?? { total: 0, fresh: 0, strong: 0, avg: 0 },
      applications: Object.fromEntries(byStatus.map((s) => [s.status, s.n])),
      topJobs: top.map((t) => userJobRow(t.uj, t.job, t.app)),
      recentApplications: recent.map((r) => ({
        id: r.a.id,
        status: r.a.status,
        stage: r.a.stage,
        origin: r.a.origin,
        subject: r.a.subject,
        sentAt: r.a.sentAt,
        updatedAt: r.a.updatedAt,
        job: r.job,
      })),
      roles,
      pipeline,
      responseRate: out ? Math.round((heardBack / out) * 100) : null,
      followUps,
      upcomingInterviews: upcoming,
      newReplies,
    };
  });
};
