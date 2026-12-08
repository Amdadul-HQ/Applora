import { and, desc, eq } from "drizzle-orm";
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { z } from "zod";
import { db } from "../db/index.js";
import { jobRoles } from "../db/schema.js";
import { requireAuth } from "../lib/auth.js";
import { badRequest, notConfigured, notFound, planLimit } from "../lib/errors.js";
import { limitsFor } from "../lib/plans.js";
import { parse } from "../lib/validate.js";
import { enqueueSearch, redis } from "../queues.js";
import { enabledProviders, rescoreRole, searchContextFor } from "../services/search/index.js";
import { resolveAccess } from "../services/userKeys.js";
import { assertCanAdd, withUserLock } from "../services/usage.js";

/** Field rules shared by create and update. No defaults here: an update must only touch the fields it sends. */
const RoleFields = {
  title: z.string().trim().min(2).max(120),
  keywords: z.array(z.string().trim().min(1).max(40)).max(20),
  location: z.string().trim().max(120).nullable(),
  country: z.string().trim().toLowerCase().length(2),
  remoteOnly: z.boolean(),
  minSalary: z.number().int().nonnegative().max(100_000_000).nullable(),
  salaryCurrency: z.string().trim().toUpperCase().length(3),
  active: z.boolean(),
};

const RoleBody = z.object({
  ...RoleFields,
  keywords: RoleFields.keywords.default([]),
  location: RoleFields.location.optional(),
  country: RoleFields.country.default("us"),
  remoteOnly: RoleFields.remoteOnly.default(false),
  minSalary: RoleFields.minSalary.optional(),
  salaryCurrency: RoleFields.salaryCurrency.default("USD"),
  active: RoleFields.active.default(true),
});

export const RolePatch = z.object(RoleFields).partial();

/** Fields that change how jobs are scored. Pausing or resuming a role doesn't need a rescore. */
const SCORING_FIELDS = ["title", "keywords", "location", "remoteOnly", "minSalary", "salaryCurrency"] as const;

export const roleRoutes: FastifyPluginAsync = async (app) => {
  requireAuth(app);

  const own = async (userId: string, id: string) => {
    const [role] = await db
      .select()
      .from(jobRoles)
      .where(and(eq(jobRoles.id, id), eq(jobRoles.userId, userId)));
    if (!role) throw notFound("Role");
    return role;
  };

  app.get("/api/roles", async (req) => {
    const roles = await db.select().from(jobRoles).where(eq(jobRoles.userId, req.user!.id)).orderBy(desc(jobRoles.createdAt));
    const results = await Promise.all(roles.map((r) => redis.get(`search-result:${r.id}`)));
    const ctx = await searchContextFor(req.user!);
    return {
      items: roles.map((r, i) => ({ ...r, lastSearch: results[i] ? JSON.parse(results[i]!) : null })),
      providers: enabledProviders(ctx).map((p) => ({
        id: p.id,
        label: p.label,
        ownKey: p.keyProvider ? ctx.keys[p.keyProvider]?.source === "own" : false,
        free: Boolean(p.free),
      })),
    };
  });

  app.post("/api/roles", async (req, reply) => {
    const body = parse(RoleBody, req.body);
    const role = await withUserLock(req.user!.id, "roles", async () => {
      await assertCanAdd(req.user!, "roles");
      const [created] = await db
        .insert(jobRoles)
        .values({ ...body, userId: req.user!.id })
        .returning();
      return created;
    });
    return reply.status(201).send({ role });
  });

  app.patch<{ Params: { id: string } }>("/api/roles/:id", async (req) => {
    const current = await own(req.user!.id, req.params.id);
    const body = parse(RolePatch, req.body);
    if (Object.keys(body).length === 0) return { role: current };
    const [role] = await db.update(jobRoles).set(body).where(eq(jobRoles.id, req.params.id)).returning();
    if (SCORING_FIELDS.some((f) => f in body)) await rescoreRole(role!);
    return { role };
  });

  app.delete<{ Params: { id: string } }>("/api/roles/:id", async (req) => {
    await own(req.user!.id, req.params.id);
    await db.delete(jobRoles).where(eq(jobRoles.id, req.params.id));
    return { ok: true };
  });

  /** Queues one manual search, counted against the user's daily allowance. */
  async function queueSearch(user: NonNullable<FastifyRequest["user"]>, roleId: string) {
    const day = new Date().toISOString().slice(0, 10);
    const key = `searches:${user.id}:${day}`;
    const used = await redis.incr(key);
    await redis.expire(key, 90_000);
    const access = await resolveAccess(user);
    const limit = access.searchesPerDay;
    if (used > limit) {
      await redis.decr(key);
      throw planLimit(`You've used all ${limit} manual searches today. Searches still run automatically.`);
    }
    // Searches beyond the plan's own allowance are paid for by the user's own keys, so only those providers run.
    const planLimitPerDay = limitsFor(user.plan).searchesPerDay;
    await enqueueSearch(roleId, { ownKeysOnly: used > planLimitPerDay });
  }

  async function assertCanSearch(user: NonNullable<FastifyRequest["user"]>) {
    const ctx = await searchContextFor(user);
    if (enabledProviders(ctx).length === 0) {
      throw notConfigured("No job search is available yet. Add your own SerpApi, JSearch or Adzuna key on the API keys page.");
    }
  }

  app.post<{ Params: { id: string } }>("/api/roles/:id/search", async (req) => {
    const role = await own(req.user!.id, req.params.id);
    await assertCanSearch(req.user!);
    await queueSearch(req.user!, role.id);
    return { queued: true, startedAt: new Date().toISOString() };
  });

  /** Searches every active role now, so the Jobs page can pull in the latest postings in one click. */
  app.post("/api/roles/sync", async (req) => {
    const startedAt = new Date().toISOString();
    const roles = await db
      .select({ id: jobRoles.id })
      .from(jobRoles)
      .where(and(eq(jobRoles.userId, req.user!.id), eq(jobRoles.active, true)));
    if (roles.length === 0) throw badRequest("Add an active role first so Applora knows what to search for.");
    await assertCanSearch(req.user!);
    const queued: string[] = [];
    for (const role of roles) {
      try {
        await queueSearch(req.user!, role.id);
        queued.push(role.id);
      } catch (err) {
        // Out of manual searches part way: sync what fits, and say so only when nothing could run.
        if (queued.length === 0) throw err;
        break;
      }
    }
    return { queued: queued.length, roleIds: queued, skipped: roles.length - queued.length, startedAt };
  });
};
