import { and, desc, eq } from "drizzle-orm";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { db } from "../db/index.js";
import { autoApplyRules, jobRoles, mailAccounts, resumes } from "../db/schema.js";
import { requireAuth } from "../lib/auth.js";
import { conflict, notFound, planLimit } from "../lib/errors.js";
import { limitsFor } from "../lib/plans.js";
import { parse } from "../lib/validate.js";
import { enqueueAutoApply, redis } from "../queues.js";
import { withUserLock } from "../services/usage.js";

/** Field rules shared by create and update. No defaults here: an update must only touch the fields it sends. */
const RuleFields = {
  roleId: z.string().uuid(),
  resumeId: z.string().uuid(),
  mailAccountId: z.string().uuid(),
  minMatchScore: z.number().int().min(0).max(100),
  dailyLimit: z.number().int().min(1).max(50),
  requireApproval: z.boolean(),
  useAi: z.boolean(),
  active: z.boolean(),
};

const RuleBody = z.object({
  ...RuleFields,
  minMatchScore: RuleFields.minMatchScore.default(70),
  dailyLimit: RuleFields.dailyLimit.default(10),
  requireApproval: RuleFields.requireApproval.default(true),
  useAi: RuleFields.useAi.default(true),
  active: RuleFields.active.default(true),
});

export const RulePatch = z.object(RuleFields).partial();

export const autoApplyRoutes: FastifyPluginAsync = async (app) => {
  requireAuth(app);

  const assertPro = (plan: "free" | "pro") => {
    if (!limitsFor(plan).autoApply) throw planLimit("Auto-apply is a Pro feature. Upgrade to turn it on.");
  };

  async function checkRefs(userId: string, body: z.infer<typeof RulePatch>) {
    if (body.roleId) {
      const [r] = await db
        .select()
        .from(jobRoles)
        .where(and(eq(jobRoles.id, body.roleId), eq(jobRoles.userId, userId)));
      if (!r) throw notFound("Role");
    }
    if (body.resumeId) {
      const [r] = await db
        .select()
        .from(resumes)
        .where(and(eq(resumes.id, body.resumeId), eq(resumes.userId, userId)));
      if (!r) throw notFound("CV");
    }
    if (body.mailAccountId) {
      const [m] = await db
        .select()
        .from(mailAccounts)
        .where(and(eq(mailAccounts.id, body.mailAccountId), eq(mailAccounts.userId, userId)));
      if (!m) throw notFound("Mailbox");
    }
  }

  app.get("/api/auto-apply", async (req) => {
    const rows = await db
      .select({
        rule: autoApplyRules,
        role: { title: jobRoles.title },
        resume: { label: resumes.label },
        mailbox: { email: mailAccounts.email },
      })
      .from(autoApplyRules)
      .innerJoin(jobRoles, eq(jobRoles.id, autoApplyRules.roleId))
      .innerJoin(resumes, eq(resumes.id, autoApplyRules.resumeId))
      .innerJoin(mailAccounts, eq(mailAccounts.id, autoApplyRules.mailAccountId))
      .where(eq(autoApplyRules.userId, req.user!.id))
      .orderBy(desc(autoApplyRules.createdAt));
    const results = await Promise.all(rows.map((r) => redis.get(`rule-result:${r.rule.id}`)));
    return {
      items: rows.map((r, i) => ({
        ...r.rule,
        roleTitle: r.role.title,
        resumeLabel: r.resume.label,
        mailboxEmail: r.mailbox.email,
        lastResult: results[i] ? JSON.parse(results[i]!) : null,
      })),
    };
  });

  app.post("/api/auto-apply", async (req, reply) => {
    assertPro(req.user!.plan);
    const body = parse(RuleBody, req.body);
    await checkRefs(req.user!.id, body);
    const rule = await withUserLock(req.user!.id, "rules", async () => {
      const [dupe] = await db
        .select({ id: autoApplyRules.id })
        .from(autoApplyRules)
        .where(and(eq(autoApplyRules.userId, req.user!.id), eq(autoApplyRules.roleId, body.roleId)));
      if (dupe) throw conflict("This role already has an auto-apply rule. Edit that one instead.");
      const [created] = await db
        .insert(autoApplyRules)
        .values({ ...body, userId: req.user!.id })
        .returning();
      return created;
    });
    return reply.status(201).send({ rule });
  });

  app.patch<{ Params: { id: string } }>("/api/auto-apply/:id", async (req) => {
    const body = parse(RulePatch, req.body);
    if (body.active) assertPro(req.user!.plan);
    await checkRefs(req.user!.id, body);
    if (Object.keys(body).length === 0) {
      const [current] = await db
        .select()
        .from(autoApplyRules)
        .where(and(eq(autoApplyRules.id, req.params.id), eq(autoApplyRules.userId, req.user!.id)));
      if (!current) throw notFound("Rule");
      return { rule: current };
    }
    const [rule] = await db
      .update(autoApplyRules)
      .set(body)
      .where(and(eq(autoApplyRules.id, req.params.id), eq(autoApplyRules.userId, req.user!.id)))
      .returning();
    if (!rule) throw notFound("Rule");
    return { rule };
  });

  app.delete<{ Params: { id: string } }>("/api/auto-apply/:id", async (req) => {
    const [rule] = await db
      .delete(autoApplyRules)
      .where(and(eq(autoApplyRules.id, req.params.id), eq(autoApplyRules.userId, req.user!.id)))
      .returning();
    if (!rule) throw notFound("Rule");
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>("/api/auto-apply/:id/run", async (req, reply) => {
    assertPro(req.user!.plan);
    const [rule] = await db
      .select()
      .from(autoApplyRules)
      .where(and(eq(autoApplyRules.id, req.params.id), eq(autoApplyRules.userId, req.user!.id)));
    if (!rule) throw notFound("Rule");
    await redis.set(`rule-result:${rule.id}`, JSON.stringify({ running: true, at: new Date().toISOString() }), "EX", 86_400);
    await enqueueAutoApply(rule.id);
    return reply.status(202).send({ queued: true });
  });
};
