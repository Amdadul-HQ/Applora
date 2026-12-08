import { and, eq, isNotNull } from "drizzle-orm";
import { db } from "../db/index.js";
import { contacts, type Job } from "../db/schema.js";
import { AppError } from "../lib/errors.js";
import { isGenericCompany, normalizeCompany, safeEmail } from "../lib/text.js";
import { redis } from "../queues.js";
import { googleSearch, googleSearchKey, type OrganicResult } from "./search/googleWeb.js";
import type { SearchContext } from "./search/types.js";
import { recordUsage, reservePlatformCall } from "./spend.js";

/**
 * Finds where to send an application: the recruiter's own address when one can be found, otherwise the company's
 * hiring address. Looks in the job post, the user's saved contacts, then Google (1–2 searches, cached per company).
 */

export type EmailKind = "recruiter" | "company" | "person";
export type EmailSource = "post" | "contacts" | "google" | "guess";

export type EmailCandidate = {
  email: string;
  kind: EmailKind;
  source: EmailSource;
  name: string | null;
  /** Why this address is listed: the sentence or search result it came from. */
  note: string | null;
  url: string | null;
};

export type EmailFinderResult = {
  candidates: EmailCandidate[];
  /** The address an application should go to by default: a recruiter first, then the company. Never a guess. */
  recommended: string | null;
  domain: string | null;
  /** When Google was last searched for this company, or null if it never was. */
  searchedAt: string | null;
  /** Whether a Google search can run: needs a search key and a company name or website to search for. */
  canSearch: boolean;
};

const EMAIL_RE = /(?<![A-Z0-9._%+-])[A-Z0-9._%+-]{1,64}@[A-Z0-9.-]{1,253}\.[A-Z]{2,24}/gi;
const IGNORED = /(noreply|no-reply|donotreply|example\.(?:com|org)|sentry|wixpress|\.png|\.jpg|\.gif|\.webp)/i;
/** Addresses for other purposes, which a CV should never go to. */
const OTHER_PURPOSE =
  /^(accessibility|accommodations?|privacy|support|help|sales|press|media|security|abuse|legal|billing|marketing|mkt|mktg|partners?|feedback|complaints?|webmaster|admin|investors?|ir|dpo|gdpr|newsletter|orders?|returns?|accounts?|finance|purchase|procurement)@/;
/** Shared inboxes: the company's address rather than a person's. */
const SHARED_INBOX =
  /^(jobs?|careers?|hr|hiring|recruit\w*|talent\w*|apply|applications?|cv|resumes?|people|vacanc\w*|info|contact|hello|office|mail|team|enquir\w*|inquir\w*|general|work|joinus|join)(?=[._@+-]|\d)/;
/** Shared inboxes meant for hiring, offered before general ones like info@ or contact@. */
const HIRING_INBOX = /^(jobs?|careers?|hr|hiring|recruit\w*|talent\w*|apply|applications?|cv|resumes?|people|vacanc\w*|joinus|join|work)(?=[._@+-]|\d)/;
const HIRING_CONTEXT = /recruit|talent|\bhr\b|human resources?|hiring|people (?:team|partner|ops)|send (?:your )?(?:cv|resume)|apply|acquisition/i;
const FREE_MAIL = /@(gmail|googlemail|yahoo|ymail|hotmail|outlook|live|msn|icloud|me|aol|proton(?:mail)?|gmx|zoho|yandex|mail)\.[a-z.]+$/i;

/** Sites that are never a company's own website. */
const NOT_COMPANY_SITE =
  /(^|\.)(linkedin|facebook|fb|instagram|twitter|x|youtube|tiktok|wikipedia|glassdoor|indeed|bdjobs|himalayas|jobicy|adzuna|ziprecruiter|monster|simplyhired|wellfound|angel|crunchbase|google|bing|yelp|trustpilot|github|medium|reddit|quora|serper|serpapi|zoominfo|apollo|rocketreach|lusha|signalhire|contactout|dnb|bloomberg|reuters|ycombinator)\.[a-z.]+$/i;

const CACHE_DAYS = 30;
const cacheKey = (company: string, domain: string | null) => `emails:${domain ?? normalizeCompany(company)}`;

type Cached = { domain: string | null; found: EmailCandidate[]; at: string };

/** Every address in a text, with the words just before and around it. */
export function emailsInText(text: string | null | undefined): { email: string; context: string }[] {
  if (!text) return [];
  const out: { email: string; context: string }[] = [];
  for (const m of text.matchAll(EMAIL_RE)) {
    const email = safeEmail(m[0].replace(/[.,;:]+$/, ""));
    if (!email || IGNORED.test(email) || OTHER_PURPOSE.test(email)) continue;
    const context = text.slice(Math.max(0, m.index! - 100), m.index! + m[0].length + 60).replace(/\s+/g, " ").trim();
    if (!out.some((o) => o.email === email)) out.push({ email, context });
  }
  return out;
}

/** Recruiter (a person who hires), company (a shared inbox), or another person at the company. */
export function classifyEmail(email: string, context: string, inJobPost = false): EmailKind {
  if (SHARED_INBOX.test(email)) return "company";
  // A personal address written into a job post is the person running the hiring.
  if (inJobPost || HIRING_CONTEXT.test(context)) return "recruiter";
  return "person";
}

/** "careers.acme.co.uk" → "acme.co.uk"; "www.acme.com" → "acme.com". */
export function baseDomain(host: string): string {
  const parts = host.toLowerCase().replace(/^www\./, "").split(".");
  const secondLevel = parts.length >= 3 && /^(co|com|org|net|ac|gov|edu|ltd|plc)$/.test(parts[parts.length - 2]!);
  return parts.slice(secondLevel ? -3 : -2).join(".");
}

const hostOf = (url: string | null | undefined) => {
  try {
    return url ? new URL(url).hostname : null;
  } catch {
    return null;
  }
};

/** The company's website from what the job already says: its apply link, or a company address in the post. */
export function domainFromJob(job: Pick<Job, "applyUrl" | "url" | "description" | "applyEmail">): string | null {
  for (const url of [job.applyUrl, job.url]) {
    const host = hostOf(url);
    if (host && !NOT_COMPANY_SITE.test(host)) return baseDomain(host);
  }
  const companyMail = [job.applyEmail, ...emailsInText(job.description).map((e) => e.email)].find((e) => e && !FREE_MAIL.test(e));
  return companyMail ? baseDomain(companyMail.split("@")[1]!) : null;
}

/** Picks the company's website from Google results for its name. */
export function domainFromResults(results: OrganicResult[], company: string): string | null {
  const words = normalizeCompany(company).split(" ").filter((w) => w.length > 2);
  const hosts = results.map((r) => hostOf(r.link)).filter((h): h is string => Boolean(h) && !NOT_COMPANY_SITE.test(h!));
  // Prefer a site whose name contains the company's name ("acme" in acme-tech.com), else the first real site.
  const named = hosts.find((h) => words.some((w) => h.replace(/[^a-z0-9]/g, "").includes(w.replace(/[^a-z0-9]/g, ""))));
  const host = named ?? hosts[0];
  return host ? baseDomain(host) : null;
}

/** Addresses at the company's domain found in Google results, each with the result it came from. */
export function emailsFromResults(results: OrganicResult[], domain: string): EmailCandidate[] {
  const found: EmailCandidate[] = [];
  for (const r of results) {
    const text = `${r.title ?? ""}\n${r.snippet ?? ""}`;
    for (const { email, context } of emailsInText(text)) {
      const at = email.split("@")[1]!;
      if (at !== domain && !at.endsWith(`.${domain}`)) continue;
      if (found.some((f) => f.email === email)) continue;
      found.push({ email, kind: classifyEmail(email, context), source: "google", name: null, note: context.slice(0, 200), url: r.link ?? null });
    }
  }
  return found;
}

/** The order addresses are offered in: recruiters first, then the company's inbox, then anyone else. */
const KIND_ORDER: Record<EmailKind, number> = { recruiter: 0, company: 1, person: 2 };
const SOURCE_ORDER: Record<EmailSource, number> = { post: 0, contacts: 1, google: 2, guess: 3 };

function merge(lists: EmailCandidate[][]): EmailCandidate[] {
  const seen = new Map<string, EmailCandidate>();
  for (const c of lists.flat()) if (!seen.has(c.email)) seen.set(c.email, c);
  const inbox = (c: EmailCandidate) => (c.kind === "company" && !HIRING_INBOX.test(c.email) ? 1 : 0);
  return [...seen.values()].sort(
    (a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || inbox(a) - inbox(b) || SOURCE_ORDER[a.source] - SOURCE_ORDER[b.source],
  );
}

export function recommend(candidates: EmailCandidate[]): string | null {
  return candidates.find((c) => c.source !== "guess" && c.kind !== "person")?.email ?? null;
}

function fromPost(job: Pick<Job, "description" | "applyEmail">): EmailCandidate[] {
  const found = emailsInText(job.description).map(
    ({ email, context }): EmailCandidate => ({
      email,
      kind: classifyEmail(email, context, true),
      source: "post",
      name: null,
      note: context.slice(0, 200),
      url: null,
    }),
  );
  const apply = safeEmail(job.applyEmail);
  if (apply && !found.some((f) => f.email === apply)) {
    found.unshift({ email: apply, kind: classifyEmail(apply, "", true), source: "post", name: null, note: "Listed as the application email.", url: null });
  }
  return found;
}

async function fromContacts(userId: string, company: string): Promise<EmailCandidate[]> {
  const rows = await db
    .select({ name: contacts.name, title: contacts.title, email: contacts.email })
    .from(contacts)
    .where(and(eq(contacts.userId, userId), eq(contacts.companyKey, normalizeCompany(company)), isNotNull(contacts.email)));
  return rows.flatMap((c) => {
    const email = safeEmail(c.email);
    if (!email) return [];
    const kind: EmailKind = SHARED_INBOX.test(email) ? "company" : HIRING_CONTEXT.test(c.title ?? "") || !c.title ? "recruiter" : "person";
    return [{ email, kind, source: "contacts" as const, name: c.name, note: c.title ? `${c.name}, ${c.title}` : c.name, url: null }];
  });
}

/** Common hiring inboxes at the company's domain. Offered only when nothing better was found, and never picked by default. */
function guesses(domain: string): EmailCandidate[] {
  return ["careers", "hr", "jobs"].map((local) => ({
    email: `${local}@${domain}`,
    kind: "company" as const,
    source: "guess" as const,
    name: null,
    note: "A common hiring address at this company's domain. Not confirmed, so it may bounce.",
    url: null,
  }));
}

async function readCache(company: string, domain: string | null): Promise<Cached | null> {
  const raw = (await redis.get(cacheKey(company, domain))) ?? (domain ? await redis.get(cacheKey(company, null)) : null);
  return raw ? (JSON.parse(raw) as Cached) : null;
}

function assemble(post: EmailCandidate[], saved: EmailCandidate[], cached: Cached | null, domain: string | null, canSearch: boolean): EmailFinderResult {
  const google = cached?.found ?? [];
  const known = merge([post, saved, google]);
  const site = cached?.domain ?? domain;
  // Guesses only once a search has come back empty, so the user knows Google was tried first.
  const withGuesses = cached && site && !known.some((c) => c.kind !== "person") ? merge([known, guesses(site)]) : known;
  return { candidates: withGuesses, recommended: recommend(withGuesses), domain: site, searchedAt: cached?.at ?? null, canSearch };
}

type JobForEmails = Pick<Job, "company" | "description" | "applyEmail" | "applyUrl" | "url">;

/** What's known without spending a search: the post, saved contacts, and an earlier search for this company. */
export async function knownEmails(userId: string, job: JobForEmails, ctx: SearchContext): Promise<EmailFinderResult> {
  const domain = domainFromJob(job);
  const [saved, cached] = await Promise.all([fromContacts(userId, job.company), readCache(job.company, domain)]);
  const canSearch = Boolean(googleSearchKey(ctx)) && (Boolean(domain) || !isGenericCompany(normalizeCompany(job.company)));
  return assemble(fromPost(job), saved, cached, domain, canSearch);
}

/** Searches Google for the company's website and the addresses at it, then caches what it found for 30 days. */
export async function searchEmails(userId: string, job: JobForEmails, ctx: SearchContext, country: string): Promise<EmailFinderResult> {
  const key = googleSearchKey(ctx);
  if (!key) throw new Error("No Google search key is set up.");
  const search = async (query: string) => {
    if (!key.own) await reservePlatformCall(userId, "search");
    try {
      const results = await googleSearch(key, query, country);
      await recordUsage(userId, "search", "email_finder", key.own ? "own" : "platform");
      return results;
    } catch (err) {
      await recordUsage(userId, "search", "email_finder", key.own ? "own" : "platform", false);
      const detail = /"message":"([^"]+)"/.exec(String((err as Error).message))?.[1] ?? "the search service didn't answer";
      throw new AppError(502, "search_failed", `Google search failed: ${detail}. Try again later, or type the address yourself.`);
    }
  };

  const company = job.company.replace(/"/g, "").trim();
  let domain = domainFromJob(job);
  if (!domain && !isGenericCompany(normalizeCompany(company))) {
    domain = domainFromResults(await search(`"${company}" official website`), company);
  }
  const found = domain
    ? // Serper's free plan refuses queries for "@domain", so this asks the way a person would.
      emailsFromResults(await search(`${domain} email hr OR careers OR recruiter OR jobs OR hiring`), domain)
    : [];
  const cached: Cached = { domain, found, at: new Date().toISOString() };
  await redis.set(cacheKey(job.company, domain), JSON.stringify(cached), "EX", CACHE_DAYS * 86_400);
  if (domain) await redis.set(cacheKey(job.company, null), JSON.stringify(cached), "EX", CACHE_DAYS * 86_400);

  const saved = await fromContacts(userId, job.company);
  return assemble(fromPost(job), saved, cached, domain, true);
}
