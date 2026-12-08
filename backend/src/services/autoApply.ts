import { and, desc, eq, gte, inArray, isNotNull, isNull, or } from "drizzle-orm";
import { db } from "../db/index.js";
import { applications, autoApplyRules, jobs, userJobs, users } from "../db/schema.js";
import { limitsFor } from "../lib/plans.js";
import { createDraft, queueSend, sentToday } from "./applications.js";

export type RuleRunResult = { drafted: number; queued: number; skipped: number; reason?: string };

/**
 * Applies a rule: finds this role's best new matches that have an application email,
 * writes drafts, and sends them straight away when the rule doesn't require approval.
 */
export async function runRule(ruleId: string): Promise<RuleRunResult> {
  const [rule] = await db.select().from(autoApplyRules).where(eq(autoApplyRules.id, ruleId));
  if (!rule || !rule.active) return { drafted: 0, queued: 0, skipped: 0, reason: "Rule is paused or deleted." };
  const [user] = await db.select().from(users).where(eq(users.id, rule.userId));
  if (!user) return { drafted: 0, queued: 0, skipped: 0, reason: "User not found." };
  if (!limitsFor(user.plan).autoApply) {
    await db.update(autoApplyRules).set({ active: false }).where(eq(autoApplyRules.id, rule.id));
    return { drafted: 0, queued: 0, skipped: 0, reason: "Auto-apply needs the Pro plan. The rule was paused." };
  }

  const remaining = rule.dailyLimit - (await sentToday(user.id, rule.id));
  if (remaining <= 0) {
    await db.update(autoApplyRules).set({ lastRunAt: new Date() }).where(eq(autoApplyRules.id, rule.id));
    return { drafted: 0, queued: 0, skipped: 0, reason: "Daily limit reached." };
  }

  const candidates = await db
    .select({ uj: userJobs })
    .from(userJobs)
    .innerJoin(jobs, eq(jobs.id, userJobs.jobId))
    .leftJoin(applications, and(eq(applications.jobId, userJobs.jobId), eq(applications.userId, userJobs.userId)))
    .where(
      and(
        eq(userJobs.userId, user.id),
        eq(userJobs.roleId, rule.roleId),
        inArray(userJobs.status, ["new", "saved"]),
        gte(userJobs.matchScore, rule.minMatchScore),
        isNotNull(jobs.applyEmail),
        isNull(applications.id),
        // Never apply after the deadline.
        or(isNull(jobs.deadline), gte(jobs.deadline, new Date())),
      ),
    )
    .orderBy(desc(userJobs.matchScore))
    .limit(remaining);

  let drafted = 0;
  let skipped = 0;
  const created: string[] = [];
  for (const { uj } of candidates) {
    try {
      const app = await createDraft(user, {
        userJobId: uj.id,
        resumeId: rule.resumeId,
        mailAccountId: rule.mailAccountId,
        useAi: rule.useAi,
        origin: "auto",
        ruleId: rule.id,
      });
      created.push(app.id);
      drafted++;
    } catch {
      skipped++;
    }
  }

  let queued = 0;
  let reason: string | undefined;
  if (!rule.requireApproval && created.length) {
    try {
      queued = await queueSend(user, created);
    } catch (err) {
      reason = err instanceof Error ? err.message : String(err);
    }
  }
  await db.update(autoApplyRules).set({ lastRunAt: new Date() }).where(eq(autoApplyRules.id, rule.id));
  return { drafted, queued, skipped, reason };
}
