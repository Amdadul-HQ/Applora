import type { Job, Queue } from "bullmq";
import { and, count, desc, eq, gte, ilike, isNull, or, sql } from "drizzle-orm";
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { z } from "zod";
import { db } from "../db/index.js";
import { adminActions, applications, appErrors, jobRoles, resumes, sessions, usageEvents, users } from "../db/schema.js";
import { requireAdmin } from "../lib/auth.js";
import { badRequest, notFound } from "../lib/errors.js";
import { parse } from "../lib/validate.js";
import { autoApplyQueue, facebookQueue, inboxQueue, mailQueue, researchQueue, schedulerQueue, searchQueue } from "../queues.js";
import { platformCallsLeft } from "../services/spend.js";
import { stripeFor } from "../services/billing.js";
import { adminPaymentSettings, PAYMENT_PROVIDERS, savedPaymentSettings, savePaymentSettings, type PaymentProvider } from "../services/paymentSettings.js";
import { testSslCommerz } from "../services/sslcommerz.js";
import { appUrl } from "../lib/auth.js";
import { AppError } from "../lib/errors.js";

const QUEUES: Record<string, Queue> = {
  search: searchQueue,
  mail: mailQueue,
  research: researchQueue,
  "auto-apply": autoApplyQueue,
  "facebook-pages": facebookQueue,
  inbox: inboxQueue,
  scheduler: schedulerQueue,
};
const queueOf = (name: string) => {
  const q = QUEUES[name];
  if (!q) throw notFound("Queue");
  return q;
};
const DAY = 86_400_000;

async function audit(
  req: FastifyRequest,
  action: string,
  targetType: string,
  targetId: string | null,
  details: Record<string, unknown> = {},
) {
  await db.insert(adminActions).values({ adminId: req.user!.id, adminEmail: req.user!.email, action, targetType, targetId, details });
}

const jobSummary = (j: Job) => ({
  id: j.id,
  name: j.name,
  data: j.data,
  attemptsMade: j.attemptsMade,
  failedReason: j.failedReason?.slice(0, 500) ?? null,
  timestamp: j.timestamp,
  finishedOn: j.finishedOn ?? null,
});

/** The admin area: health of the service, users, queues, errors and paid-API spend. Every change is written to admin_actions. */
export const adminRoutes: FastifyPluginAsync = async (app) => {
  requireAdmin(app);

  app.get("/api/admin/overview", async () => {
    const since7 = new Date(Date.now() - 7 * DAY);
    const [[u], [signups], [sent], [errors], queues] = await Promise.all([
      db
        .select({
          total: count(),
          pro: sql<number>`count(*) filter (where ${users.plan} = 'pro')::int`,
          verified: sql<number>`count(*) filter (where ${users.emailVerifiedAt} is not null)::int`,
        })
        .from(users),
      db.select({ n: count() }).from(users).where(gte(users.createdAt, since7)),
      db
        .select({ n: count() })
        .from(applications)
        .where(and(gte(applications.sentAt, since7), eq(applications.method, "email"), eq(applications.status, "sent"))),
      db.select({ n: count() }).from(appErrors).where(isNull(appErrors.resolvedAt)),
      Promise.all(
        Object.entries(QUEUES).map(async ([name, q]) => ({
          name,
          ...(await q.getJobCounts("waiting", "active", "delayed", "failed", "prioritized")),
        })),
      ),
    ]);
    return {
      users: { total: u!.total, pro: u!.pro, verified: u!.verified, signups7d: signups!.n },
      applicationsSent7d: sent!.n,
      openErrors: errors!.n,
      queues,
    };
  });

  app.get("/api/admin/users", async (req) => {
    const q = parse(
      z.object({
        q: z.string().trim().max(200).optional(),
        page: z.coerce.number().int().min(1).default(1),
        pageSize: z.coerce.number().int().min(1).max(100).default(25),
      }),
      req.query,
    );
    const where = q.q
      ? or(ilike(users.email, `%${q.q.replace(/[%_\\]/g, "")}%`), ilike(users.name, `%${q.q.replace(/[%_\\]/g, "")}%`))
      : undefined;
    const [rows, [total]] = await Promise.all([
      db
        .select({
          id: users.id,
          email: users.email,
          name: users.name,
          plan: users.plan,
          isAdmin: users.isAdmin,
          emailVerified: sql<boolean>`${users.emailVerifiedAt} is not null`,
          createdAt: users.createdAt,
          roles: sql<number>`(select count(*)::int from ${jobRoles} r where r.user_id = ${users}.id)`,
          applications: sql<number>`(select count(*)::int from ${applications} a where a.user_id = ${users}.id and a.stage is not null)`,
          platformCalls7d: sql<number>`(select count(*)::int from ${usageEvents} e where e.user_id = ${users}.id and e.key_source = 'platform' and e.created_at > now() - interval '7 days')`,
        })
        .from(users)
        .where(where)
        .orderBy(desc(users.createdAt))
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize),
      db.select({ n: count() }).from(users).where(where),
    ]);
    return { items: rows, total: total!.n, page: q.page, pageSize: q.pageSize };
  });

  app.get<{ Params: { id: string } }>("/api/admin/users/:id", async (req) => {
    const [user] = await db.select().from(users).where(eq(users.id, req.params.id));
    if (!user) throw notFound("User");
    const [usage, [cvs], [activeSessions], aiLeft, searchLeft] = await Promise.all([
      db
        .select({ kind: usageEvents.kind, operation: usageEvents.operation, keySource: usageEvents.keySource, n: count() })
        .from(usageEvents)
        .where(and(eq(usageEvents.userId, user.id), gte(usageEvents.createdAt, new Date(Date.now() - 30 * DAY))))
        .groupBy(usageEvents.kind, usageEvents.operation, usageEvents.keySource),
      db.select({ n: count() }).from(resumes).where(eq(resumes.userId, user.id)),
      db
        .select({ n: count() })
        .from(sessions)
        .where(and(eq(sessions.userId, user.id), gte(sessions.expiresAt, new Date()))),
      platformCallsLeft(user.id, "ai"),
      platformCallsLeft(user.id, "search"),
    ]);
    return {
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        plan: user.plan,
        isAdmin: user.isAdmin,
        emailVerifiedAt: user.emailVerifiedAt,
        createdAt: user.createdAt,
        stripeCustomerId: user.stripeCustomerId,
      },
      cvs: cvs!.n,
      activeSessions: activeSessions!.n,
      usage30d: usage,
      platformCallsLeftToday: { ai: aiLeft, search: searchLeft },
    };
  });

  /** Plan changes here are comps or corrections; Stripe stays the source of truth for paying customers. */
  app.patch<{ Params: { id: string } }>("/api/admin/users/:id", async (req) => {
    const body = parse(z.object({ plan: z.enum(["free", "pro"]), isAdmin: z.boolean() }).partial(), req.body);
    if (Object.keys(body).length === 0) throw badRequest("Nothing to change.");
    if (body.isAdmin === false && req.params.id === req.user!.id) throw badRequest("You can't remove your own admin access.");
    const [user] = await db
      .update(users)
      .set(body)
      .where(eq(users.id, req.params.id))
      .returning({ id: users.id, email: users.email, plan: users.plan, isAdmin: users.isAdmin });
    if (!user) throw notFound("User");
    await audit(req, "update_user", "user", user.id, { ...body, email: user.email });
    return { user };
  });

  app.post<{ Params: { id: string } }>("/api/admin/users/:id/sign-out", async (req) => {
    const [user] = await db.select({ id: users.id, email: users.email }).from(users).where(eq(users.id, req.params.id));
    if (!user) throw notFound("User");
    const gone = await db.delete(sessions).where(eq(sessions.userId, user.id)).returning({ id: sessions.id });
    await audit(req, "sign_out_everywhere", "user", user.id, { email: user.email, sessions: gone.length });
    return { signedOut: gone.length };
  });

  app.get<{ Params: { name: string } }>("/api/admin/queues/:name/failed", async (req) => {
    const jobs = await queueOf(req.params.name).getJobs(["failed"], 0, 49, false);
    return { items: jobs.filter(Boolean).map((j) => jobSummary(j!)) };
  });

  app.post<{ Params: { name: string; jobId: string } }>("/api/admin/queues/:name/jobs/:jobId/retry", async (req) => {
    const job = await queueOf(req.params.name).getJob(req.params.jobId);
    if (!job) throw notFound("Job");
    await job.retry("failed");
    await audit(req, "retry_job", "job", `${req.params.name}/${job.id}`);
    return { ok: true };
  });

  app.delete<{ Params: { name: string; jobId: string } }>("/api/admin/queues/:name/jobs/:jobId", async (req) => {
    const job = await queueOf(req.params.name).getJob(req.params.jobId);
    if (!job) throw notFound("Job");
    await job.remove();
    await audit(req, "remove_job", "job", `${req.params.name}/${job.id}`);
    return { ok: true };
  });

  app.get("/api/admin/errors", async (req) => {
    const q = parse(z.object({ status: z.enum(["open", "resolved", "all"]).default("open") }), req.query);
    const where =
      q.status === "open" ? isNull(appErrors.resolvedAt) : q.status === "resolved" ? sql`${appErrors.resolvedAt} is not null` : undefined;
    const items = await db.select().from(appErrors).where(where).orderBy(desc(appErrors.lastSeenAt)).limit(200);
    return { items };
  });

  app.patch<{ Params: { id: string } }>("/api/admin/errors/:id", async (req) => {
    const body = parse(z.object({ resolved: z.boolean() }), req.body);
    const [row] = await db
      .update(appErrors)
      .set({ resolvedAt: body.resolved ? new Date() : null })
      .where(eq(appErrors.id, req.params.id))
      .returning({ id: appErrors.id, message: appErrors.message });
    if (!row) throw notFound("Error");
    await audit(req, body.resolved ? "resolve_error" : "reopen_error", "error", row.id, { message: row.message.slice(0, 200) });
    return { ok: true };
  });

  /** Paid-API calls per day for two weeks, and who made the most on Applora's keys this week. */
  app.get("/api/admin/usage", async () => {
    const since = new Date(Date.now() - 14 * DAY);
    const [daily, top] = await Promise.all([
      db
        .select({
          day: sql<string>`to_char(date_trunc('day', ${usageEvents.createdAt}), 'YYYY-MM-DD')`,
          kind: usageEvents.kind,
          keySource: usageEvents.keySource,
          n: count(),
        })
        .from(usageEvents)
        .where(gte(usageEvents.createdAt, since))
        .groupBy(sql`1`, usageEvents.kind, usageEvents.keySource)
        .orderBy(sql`1`),
      db
        .select({
          userId: usageEvents.userId,
          email: users.email,
          ai: sql<number>`count(*) filter (where ${usageEvents.kind} = 'ai')::int`,
          search: sql<number>`count(*) filter (where ${usageEvents.kind} = 'search')::int`,
          failed: sql<number>`count(*) filter (where not ${usageEvents.ok})::int`,
        })
        .from(usageEvents)
        .innerJoin(users, eq(users.id, usageEvents.userId))
        .where(and(gte(usageEvents.createdAt, new Date(Date.now() - 7 * DAY)), eq(usageEvents.keySource, "platform")))
        .groupBy(usageEvents.userId, users.email)
        .orderBy(sql`count(*) desc`)
        .limit(20),
    ]);
    return { daily, top };
  });

  const providerOf = (p: string): PaymentProvider => {
    if (!PAYMENT_PROVIDERS.includes(p as PaymentProvider)) throw notFound("Payment provider");
    return p as PaymentProvider;
  };

  /** Payment gateways: settings (secrets as hints only) and the addresses to paste into each gateway's dashboard. */
  app.get("/api/admin/payments", async () => ({
    providers: await adminPaymentSettings(),
    urls: {
      stripeWebhook: appUrl("/api/billing/webhook"),
      sslcommerzIpn: appUrl("/api/billing/sslcommerz/ipn"),
    },
  }));

  app.put<{ Params: { provider: string } }>("/api/admin/payments/:provider", async (req) => {
    const provider = providerOf(req.params.provider);
    await savePaymentSettings(provider, req.body, req.user!.email);
    const body = req.body as { enabled?: boolean; secrets?: Record<string, string> };
    // Which secrets changed is logged, never their values.
    await audit(req, "payments.update", "payment_provider", provider, {
      enabled: body.enabled,
      secretsChanged: Object.keys(body.secrets ?? {}),
    });
    return { providers: await adminPaymentSettings() };
  });

  /** Checks the saved credentials against the gateway without charging anyone. */
  app.post<{ Params: { provider: string } }>("/api/admin/payments/:provider/test", async (req) => {
    const provider = providerOf(req.params.provider);
    const saved = await savedPaymentSettings(provider);
    if (saved.provider === "stripe") {
      if (!saved.secretKey) throw badRequest("Save a Stripe secret key first.");
      try {
        const stripe = stripeFor(saved.secretKey);
        if (!saved.priceId) {
          await stripe.balance.retrieve();
          return { ok: true, message: "Stripe accepted the secret key. Add the Pro price ID next." };
        }
        const price = await stripe.prices.retrieve(saved.priceId);
        const amount = price.unit_amount != null ? (price.unit_amount / 100).toFixed(2) : "?";
        const every = price.recurring ? `every ${price.recurring.interval_count > 1 ? `${price.recurring.interval_count} ` : ""}${price.recurring.interval}` : "one-off";
        return {
          ok: true,
          message: `Stripe ${saved.secretKey.includes("_test_") ? "test mode" : "live mode"}: Pro is ${amount} ${price.currency.toUpperCase()} ${every}.${price.recurring ? "" : " Subscriptions need a recurring price."}`,
        };
      } catch (err) {
        throw new AppError(400, "payment_test_failed", `Stripe said: ${(err as Error).message}`);
      }
    }
    return testSslCommerz({ ...saved, priceBdt: saved.priceBdt || 10 });
  });

  app.get("/api/admin/actions", async () => ({
    items: await db.select().from(adminActions).orderBy(desc(adminActions.createdAt)).limit(100),
  }));
};
