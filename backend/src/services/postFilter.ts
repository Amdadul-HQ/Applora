import { and, desc, eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { jobRoles, jobs, sourcePosts, userJobs, type JobRole, type User } from "../db/schema.js";
import { sha256 } from "../lib/crypto.js";
import { extractDeadline, isExpired } from "../lib/deadline.js";
import { looksLikeHiringPost, simpleParsePost } from "../lib/postParse.js";
import { parseSalary } from "../lib/salary.js";
import { extractApplyEmail, ownerTag, safeHttpUrl, tokenize } from "../lib/text.js";
import { assessHiringPosts, type PostAssessment } from "./ai.js";
import { storeAndScore } from "./search/index.js";
import { resolveAccess } from "./userKeys.js";

export type RawPost = {
  /** The post's ID on the source, or a hash of its text. */
  externalId: string;
  text: string;
  url: string | null;
  postedAt: Date | null;
  sourceName: string | null;
};

export type Channel = "facebook_page" | "facebook_email";
export type IngestSummary = { checked: number; added: number; skipped: Record<string, number> };

const SCAM =
  /(registration|processing|training|security|joining)\s+(fee|charge|money)|pay\s+(?:a\s+)?(?:small\s+)?(?:fee|deposit)|deposit\s+(?:of\s+)?(?:tk|৳|rs|\$)|send\s+(?:money|payment)\s+(?:via|by|through)\s+(?:bkash|nagad|rocket|paypal)|earn\s+\d[\d,]*\s*(?:tk|taka|\$)?\s*(?:daily|per\s+day)\s+from\s+home/i;

/** Rule-based check used when the user has no AI. Simpler than the AI, but follows the same verdicts. */
export function assessWithoutAi(roles: Pick<JobRole, "title" | "keywords">[], post: RawPost): PostAssessment {
  const parsed = simpleParsePost(post.text);
  const tokens = new Set(tokenize(post.text));
  const lower = post.text.toLowerCase();
  let best: { index: number; score: number } | null = null;
  roles.forEach((r, i) => {
    const words = tokenize(r.title);
    const titleHits = words.filter((w) => tokens.has(w)).length / Math.max(1, words.length);
    const kwHits = r.keywords.filter((k) => lower.includes(k.toLowerCase())).length;
    const score = titleHits + Math.min(0.5, kwHits * 0.2);
    if (score >= 0.5 && (!best || score > best.score)) best = { index: i, score };
  });
  const deadline = extractDeadline(post.text, post.postedAt ?? new Date());
  const isHiringPost = looksLikeHiringPost(post.text);
  const scamRisk = SCAM.test(post.text);
  const matched = best as { index: number } | null;
  return {
    index: 1,
    isHiringPost,
    scamRisk,
    matchedRole: matched ? matched.index : null,
    title: parsed.title || (matched ? roles[matched.index]!.title : ""),
    company: parsed.company || post.sourceName || "Unknown",
    location: parsed.location,
    remote: parsed.remote,
    salaryText: parsed.salaryText,
    applyEmail: parsed.applyEmail,
    applyUrl: parsed.applyUrl,
    deadline: deadline ? deadline.toISOString().slice(0, 10) : null,
    reason: scamRisk
      ? "It asks applicants to pay money, which is a common scam sign."
      : !isHiringPost
        ? "It doesn't read like a job opening."
        : matched
          ? `It mentions ${roles[matched.index]!.title} work.`
          : "It's a job opening, but not for one of your roles.",
  };
}

const toDeadline = (iso: string | null, text: string, postedAt: Date | null) => {
  if (iso && /^\d{4}-\d{2}-\d{2}$/.test(iso)) return new Date(`${iso}T23:59:59Z`);
  return extractDeadline(text, postedAt ?? new Date());
};

/**
 * Checks posts for one user and adds the good ones as jobs:
 * a real hiring post, not a likely scam, matching one of their roles, and still open.
 * Every post is logged with its verdict so the user can see why.
 */
export async function ingestPosts(user: Pick<User, "id" | "plan">, channel: Channel, posts: RawPost[]): Promise<IngestSummary> {
  const summary: IngestSummary = { checked: 0, added: 0, skipped: {} };
  const skip = (k: string) => (summary.skipped[k] = (summary.skipped[k] ?? 0) + 1);
  if (posts.length === 0) return summary;

  // Leave out posts already checked.
  const seen = await db
    .select({ externalId: sourcePosts.externalId })
    .from(sourcePosts)
    .where(and(eq(sourcePosts.userId, user.id), eq(sourcePosts.channel, channel)));
  const seenIds = new Set(seen.map((s) => s.externalId));
  const fresh = posts.filter((p) => p.text.trim().length >= 20 && !seenIds.has(p.externalId));
  for (const p of posts) if (seenIds.has(p.externalId)) skip("duplicate");
  if (fresh.length === 0) return summary;

  const roles = await db
    .select()
    .from(jobRoles)
    .where(and(eq(jobRoles.userId, user.id), eq(jobRoles.active, true)));
  const access = await resolveAccess(user);

  let assessments: PostAssessment[] = [];
  if (access.ai && roles.length) {
    try {
      for (let i = 0; i < fresh.length; i += 8) {
        const batch = fresh.slice(i, i + 8);
        assessments.push(...(await assessHiringPosts({ key: access.ai, userId: user.id }, roles, batch)));
      }
    } catch {
      assessments = fresh.map((p) => assessWithoutAi(roles, p));
    }
  } else {
    assessments = fresh.map((p) => assessWithoutAi(roles, p));
  }

  for (const [i, post] of fresh.entries()) {
    summary.checked++;
    const a = assessments[i]!;
    const deadline = toDeadline(a.deadline, post.text, post.postedAt);
    const verdict: "added" | "not_hiring" | "no_match" | "expired" | "scam" = !a.isHiringPost
      ? "not_hiring"
      : a.scamRisk
        ? "scam"
        : a.matchedRole === null || !roles[a.matchedRole]
          ? "no_match"
          : isExpired(deadline)
            ? "expired"
            : "added";

    let jobId: string | null = null;
    if (verdict === "added") {
      const role = roles[a.matchedRole!]!;
      const salary = parseSalary(a.salaryText ?? post.text);
      // Posts from a user's own Pages and groups are stored as that user's jobs. Another user who follows the same Page gets
      // their own copy, so nobody can change the title, description or apply address someone else sees.
      const externalId = `${channel}:${ownerTag(user.id)}:${post.externalId}`;
      await storeAndScore(
        role,
        [
          {
            source: "facebook",
            externalId,
            title: a.title || role.title,
            company: a.company || post.sourceName || "Unknown",
            location: a.location,
            remote: a.remote,
            description: post.text,
            url: post.url,
            applyUrl: a.applyUrl ?? safeHttpUrl(post.url),
            applyEmail: a.applyEmail ?? extractApplyEmail(post.text),
            salaryMin: salary?.min ?? null,
            salaryMax: salary?.max ?? null,
            salaryCurrency: salary?.currency ?? null,
            salaryPeriod: salary?.period ?? null,
            salaryEstimated: false,
            salaryText: a.salaryText,
            via: post.sourceName ? `${post.sourceName} on Facebook` : "Facebook",
            postedAt: post.postedAt ?? new Date(),
            deadline,
          },
        ],
        user.id,
      );
      const [row] = await db
        .select({ id: jobs.id })
        .from(jobs)
        .where(and(eq(jobs.source, "facebook"), eq(jobs.externalId, externalId)));
      jobId = row?.id ?? null;
      summary.added++;
    } else skip(verdict);

    await db
      .insert(sourcePosts)
      .values({
        userId: user.id,
        channel,
        externalId: post.externalId,
        sourceName: post.sourceName,
        text: post.text.slice(0, 5000),
        url: post.url,
        postedAt: post.postedAt,
        verdict,
        reason: a.reason.slice(0, 300),
        title: a.title?.slice(0, 200) || null,
        deadline,
        jobId,
      })
      .onConflictDoNothing();
  }
  return summary;
}

/** Stable ID for a post that has no ID of its own, such as one read from an email. */
export const textId = (text: string, url: string | null) =>
  sha256(`${url ?? ""}|${text.replace(/\s+/g, " ").trim().slice(0, 2000)}`).slice(0, 40);

export async function recentPosts(userId: string, limit = 20) {
  const rows = await db
    .select({ p: sourcePosts, userJobId: userJobs.id })
    .from(sourcePosts)
    .leftJoin(userJobs, and(eq(userJobs.jobId, sourcePosts.jobId), eq(userJobs.userId, sourcePosts.userId)))
    .where(eq(sourcePosts.userId, userId))
    .orderBy(desc(sourcePosts.createdAt))
    .limit(limit);
  return rows.map(({ p, userJobId }) => ({
    id: p.id,
    channel: p.channel,
    sourceName: p.sourceName,
    excerpt: p.text.slice(0, 220),
    url: p.url,
    verdict: p.verdict,
    reason: p.reason,
    title: p.title,
    deadline: p.deadline,
    createdAt: p.createdAt,
    userJobId,
  }));
}
