import { and, eq, inArray, notInArray, sql } from "drizzle-orm";
import { db } from "../../db/index.js";
import { jobRoles, jobs, resumeRoles, resumes, socialConnections, userJobs, users, type JobRole, type User } from "../../db/schema.js";
import { markKeyInvalid, markKeyUsed, resolveAccess } from "../userKeys.js";
import { decryptJson } from "../../lib/crypto.js";
import { extractDeadline, MONTH_FIRST_COUNTRIES } from "../../lib/deadline.js";
import { scoreMatch } from "../../lib/match.js";
import { isGenericCompany, normalizeCompany, ownerTag, tokenize } from "../../lib/text.js";
import { adzunaProvider } from "./adzuna.js";
import { himalayasProvider, jobicyProvider } from "./free.js";
import { jsearchProvider } from "./jsearch.js";
import { googleWebProvider } from "./googleWeb.js";
import { serpApiProvider } from "./serpapi.js";
import { recordUsage, reservePlatformCall, SpendCapError } from "../spend.js";
import type { FoundJob, JobProvider, SearchContext } from "./types.js";
import { xProvider } from "./x.js";

export const providers: JobProvider[] = [serpApiProvider, googleWebProvider, jsearchProvider, adzunaProvider, xProvider, himalayasProvider, jobicyProvider];

/** Builds the keys a user's searches run on: their own keys first, then the platform's. */
export async function searchContextFor(user: Pick<User, "id" | "plan">): Promise<SearchContext> {
  const access = await resolveAccess(user);
  const [xConn] = await db
    .select()
    .from(socialConnections)
    .where(and(eq(socialConnections.userId, user.id), eq(socialConnections.provider, "x")))
    .limit(1);
  const xUserToken = xConn ? decryptJson<{ accessToken: string }>(xConn.credentials).accessToken : undefined;
  return { keys: access.keys, xUserToken };
}

export const enabledProviders = (ctx: SearchContext) => providers.filter((p) => p.enabled(ctx));

/** Picks the CV used for scoring: one linked to the role, else the default, else the newest. */
export async function resumeForRole(userId: string, roleId: string) {
  const linked = await db
    .select({ r: resumes })
    .from(resumeRoles)
    .innerJoin(resumes, eq(resumes.id, resumeRoles.resumeId))
    .where(and(eq(resumeRoles.roleId, roleId), eq(resumes.userId, userId)))
    // Several CVs can be linked to a role: prefer the default, then the newest, so the choice is stable.
    .orderBy(sql`${resumes.isDefault} desc, ${resumes.createdAt} desc`)
    .limit(1);
  if (linked[0]) return linked[0].r;
  const [fallback] = await db
    .select()
    .from(resumes)
    .where(eq(resumes.userId, userId))
    .orderBy(sql`${resumes.isDefault} desc, ${resumes.createdAt} desc`)
    .limit(1);
  return fallback ?? null;
}

/** First part of a location ("Dhaka" from "Dhaka, Bangladesh"), or "remote". */
const city = (j: Pick<FoundJob, "location" | "remote">) =>
  j.location ? (j.location.split(/[,(|]/)[0] ?? "").trim().toLowerCase() : j.remote ? "remote" : "";

/**
 * One key for one posting, whatever the source: title words, company and city. Null when the company is unknown,
 * because "Unknown" postings from different employers must never be merged.
 */
export function fingerprintOf(j: Pick<FoundJob, "title" | "company" | "location" | "remote">): string | null {
  const company = normalizeCompany(j.company);
  if (isGenericCompany(company)) return null;
  const title = [...new Set(tokenize(j.title))].sort().join(" ");
  if (!title) return null;
  return `${title}|${company}|${city(j)}`.slice(0, 400);
}

/** The same posting often comes from several providers in one run. Keep the copy with the most detail. */
function dedupe(found: FoundJob[]): FoundJob[] {
  const best = new Map<string, FoundJob>();
  const richness = (j: FoundJob) =>
    (j.salaryMin ? 4 : 0) + (j.salaryEstimated ? -1 : 0) + (j.applyEmail ? 2 : 0) + Math.min(2, (j.description?.length ?? 0) / 2000);
  for (const [i, j] of found.entries()) {
    // Jobs without a usable fingerprint are kept as they are.
    const key = fingerprintOf(j) ?? `#${i}`;
    const current = best.get(key);
    if (!current || richness(j) > richness(current)) best.set(key, j);
  }
  return [...best.values()];
}

export type SearchResult = {
  found: number;
  added: number;
  providers: { id: string; ok: boolean; count: number; error?: string; ownKey?: boolean }[];
};

/**
 * Searches every enabled provider for a role. With `ownKeysOnly`, only providers running on the user's own keys are used:
 * that's how a Free user's own key buys extra searches without also spending the platform's keys.
 */
export async function searchForRole(role: JobRole, opts: { ownKeysOnly?: boolean } = {}): Promise<SearchResult> {
  const [owner] = await db.select({ id: users.id, plan: users.plan }).from(users).where(eq(users.id, role.userId));
  const ctx = await searchContextFor(owner ?? { id: role.userId, plan: "free" });
  // Free sources cost nothing, so they also run on the in-between searches that otherwise use only the user's own keys.
  const active = enabledProviders(ctx).filter(
    (p) => !opts.ownKeysOnly || p.free || (p.keyProvider && ctx.keys[p.keyProvider]?.source === "own"),
  );
  const query = {
    title: role.title,
    keywords: role.keywords,
    location: role.location,
    country: role.country,
    remoteOnly: role.remoteOnly,
  };

  // Providers on Applora's keys count toward the user's daily search cap; their own keys don't.
  const onPlatformKey = (p: JobProvider) =>
    p.keyProvider ? ctx.keys[p.keyProvider]?.source !== "own" : p.id === "x" ? !ctx.xUserToken : true;
  const settled = await Promise.allSettled(
    active.map(async (p) => {
      // Free sources need no key and no budget: nothing to reserve or bill.
      if (p.free) return p.search(query, ctx);
      const platform = onPlatformKey(p);
      if (platform) await reservePlatformCall(role.userId, "search");
      try {
        const found = await p.search(query, ctx);
        await recordUsage(role.userId, "search", p.id, platform ? "platform" : "own");
        return found;
      } catch (err) {
        if (!(err instanceof SpendCapError)) await recordUsage(role.userId, "search", p.id, platform ? "platform" : "own", false);
        throw err;
      }
    }),
  );
  const report: SearchResult["providers"] = [];
  const all: FoundJob[] = [];
  for (const [i, s] of settled.entries()) {
    const provider = active[i]!;
    const keyName = provider.keyProvider;
    const ownKey = keyName ? ctx.keys[keyName]?.source === "own" : false;
    if (s.status === "fulfilled") {
      report.push({ id: provider.id, ok: true, count: s.value.length, ownKey });
      all.push(...s.value);
      if (ownKey && keyName) await markKeyUsed(role.userId, keyName);
    } else {
      const error = String(s.reason?.message ?? s.reason).slice(0, 300);
      report.push({ id: provider.id, ok: false, count: 0, error, ownKey });
      // A personal key that the provider rejects is flagged so the user sees it on the API keys page.
      if (ownKey && keyName && /HTTP 40[13]|Invalid API key|unauthori[sz]ed/i.test(error)) {
        await markKeyInvalid(role.userId, keyName, `${provider.label} rejected your key during a search.`);
      }
    }
  }

  const unique = dedupe(all.filter((j) => j.title && j.company)).map((j) =>
    // An X post's title comes from the searching user's role, so each user keeps their own copy of it.
    j.source === "x" ? { ...j, externalId: `${ownerTag(role.userId)}:${j.externalId}` } : j,
  );
  const added = await storeAndScore(role, unique);
  const now = new Date();
  await db
    .update(jobRoles)
    .set(opts.ownKeysOnly ? { lastSearchedAt: now } : { lastSearchedAt: now, fullSearchedAt: now })
    .where(eq(jobRoles.id, role.id));
  return { found: unique.length, added, providers: report };
}

/** Saves jobs, then scores each one for the user. Returns how many were new to this user. */
export async function storeAndScore(role: JobRole, found: FoundJob[], importedBy?: string): Promise<number> {
  if (found.length === 0) return 0;
  const stored = await db
    .insert(jobs)
    // Read a deadline from the description when the source doesn't give one.
    .values(
      found.map((j) => ({
        ...j,
        deadline:
          j.deadline ?? extractDeadline(j.description, j.postedAt ?? new Date(), { monthFirst: MONTH_FIRST_COUNTRIES.has(role.country) }),
        importedBy: importedBy ?? null,
        fingerprint: fingerprintOf(j),
      })),
    )
    .onConflictDoUpdate({
      target: [jobs.source, jobs.externalId],
      set: {
        title: sql`excluded.title`,
        company: sql`excluded.company`,
        location: sql`excluded.location`,
        description: sql`excluded.description`,
        applyUrl: sql`excluded.apply_url`,
        applyEmail: sql`coalesce(excluded.apply_email, ${jobs.applyEmail})`,
        salaryMin: sql`coalesce(excluded.salary_min, ${jobs.salaryMin})`,
        salaryMax: sql`coalesce(excluded.salary_max, ${jobs.salaryMax})`,
        salaryCurrency: sql`coalesce(excluded.salary_currency, ${jobs.salaryCurrency})`,
        salaryPeriod: sql`coalesce(excluded.salary_period, ${jobs.salaryPeriod})`,
        // The deadline first seen is kept. Re-reading "apply within 7 days" or "Deadline: 15 Jan" on a later search would
        // otherwise count from that later day and keep reopening a closed job.
        deadline: sql`coalesce(${jobs.deadline}, excluded.deadline)`,
        fingerprint: sql`excluded.fingerprint`,
        updatedAt: new Date(),
      },
    })
    .returning();

  const resume = await resumeForRole(role.userId, role.id);
  const resumeTokens = resume ? new Set(tokenize(resume.textContent)) : undefined;
  const storedIds = stored.map((j) => j.id);
  const existing = await db
    .select({ jobId: userJobs.jobId })
    .from(userJobs)
    .where(and(eq(userJobs.userId, role.userId), inArray(userJobs.jobId, storedIds)));
  const seen = new Set(existing.map((e) => e.jobId));

  // The same posting this user already has under another source or id: don't add it a second time.
  const fingerprints = [...new Set(stored.map((j) => j.fingerprint).filter((f): f is string => Boolean(f)))];
  const known = fingerprints.length
    ? await db
        .select({ fingerprint: jobs.fingerprint })
        .from(userJobs)
        .innerJoin(jobs, eq(jobs.id, userJobs.jobId))
        .where(and(eq(userJobs.userId, role.userId), inArray(jobs.fingerprint, fingerprints), notInArray(jobs.id, storedIds)))
    : [];
  const knownFingerprints = new Set(known.map((k) => k.fingerprint));
  const fresh = stored.filter((j) => seen.has(j.id) || !j.fingerprint || !knownFingerprints.has(j.fingerprint));
  if (fresh.length === 0) return 0;

  const rows = fresh.map((job) => {
    const { score, reasons } = scoreMatch({ role, job, resumeText: resume?.textContent, resumeTokens });
    return { userId: role.userId, jobId: job.id, roleId: role.id, matchScore: score, matchReasons: reasons };
  });
  // A job found by two of the user's roles stays with the role it fits best, instead of flipping on every search.
  // The same role finding it again (maybe with new keywords or a new CV) always updates the score.
  const takeNew = sql`(${userJobs.roleId} is null or ${userJobs.roleId} = excluded.role_id or excluded.match_score > ${userJobs.matchScore})`;
  await db
    .insert(userJobs)
    .values(rows)
    .onConflictDoUpdate({
      target: [userJobs.userId, userJobs.jobId],
      set: {
        roleId: sql`case when ${takeNew} then excluded.role_id else ${userJobs.roleId} end`,
        matchScore: sql`case when ${takeNew} then excluded.match_score else ${userJobs.matchScore} end`,
        matchReasons: sql`case when ${takeNew} then excluded.match_reasons else ${userJobs.matchReasons} end`,
        updatedAt: new Date(),
      },
    });
  return fresh.filter((j) => !seen.has(j.id)).length;
}

/** Re-scores a user's saved jobs for a role, for example after a new CV is uploaded. */
export async function rescoreRole(role: JobRole) {
  const resume = await resumeForRole(role.userId, role.id);
  const resumeTokens = resume ? new Set(tokenize(resume.textContent)) : undefined;
  const rows = await db
    .select({ id: userJobs.id, job: jobs })
    .from(userJobs)
    .innerJoin(jobs, eq(jobs.id, userJobs.jobId))
    .where(and(eq(userJobs.userId, role.userId), eq(userJobs.roleId, role.id)));
  // One UPDATE per 500 jobs instead of one per job: changing a role with 2,000 jobs was 2,000 round trips.
  for (let i = 0; i < rows.length; i += 500) {
    const chunk = rows.slice(i, i + 500).map(({ id, job }) => {
      const { score, reasons } = scoreMatch({ role, job, resumeText: resume?.textContent, resumeTokens });
      return sql`(${id}::uuid, ${score}::int, ${JSON.stringify(reasons)}::jsonb)`;
    });
    await db.execute(sql`
      update ${userJobs} as uj set match_score = v.score, match_reasons = v.reasons, updated_at = now()
      from (values ${sql.join(chunk, sql`, `)}) as v(id, score, reasons)
      where uj.id = v.id`);
  }
}
