import { createHash } from "node:crypto";
import { config } from "../../config.js";
import { fetchJson } from "../../lib/http.js";
import { extractApplyEmail, tokenize } from "../../lib/text.js";
import { redis } from "../../queues.js";
import type { FoundJob, JobProvider, SearchQuery } from "./types.js";

/**
 * Free remote-job sources that need no API key, so every user gets results even before adding one.
 *
 * Their terms, which this file follows:
 * - Himalayas (himalayas.app/api): show jobs only in our own app, keep `applicationLink` unchanged for Apply, link back
 *   to the job on Himalayas, drop expired jobs, and cache: responses are cached for an hour or more on their side anyway.
 * - Jobicy: credit Jobicy with a link to the source, and send Apply to the job's original URL.
 * Remotive is left out on purpose: its terms forbid showing its jobs behind a sign-up, and allow about 4 calls a day.
 */

const CACHE_SECONDS = 2 * 3600;
const UA = "Applora/1.0 (job search)";

const enabledSources = () =>
  new Set(
    config.FREE_JOB_SOURCES.split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );

/** One cached GET per distinct query, shared by every user, so the sources see a handful of calls an hour at most. */
async function cachedJson<T>(source: string, url: string): Promise<T> {
  const key = `free-jobs:${source}:${createHash("sha256").update(url).digest("hex").slice(0, 32)}`;
  const hit = await redis.get(key);
  if (hit) return JSON.parse(hit) as T;
  const data = await fetchJson<T>(url, { headers: { "User-Agent": UA, Accept: "application/json" } }, 20_000);
  await redis.set(key, JSON.stringify(data), "EX", CACHE_SECONDS);
  return data;
}

// ---------------------------------------------------------------- helpers

/** Plain text from a job description's HTML: paragraphs and list items become lines, entities are decoded. */
export function htmlToText(html: string | null | undefined): string {
  if (!html) return "";
  return html
    .replace(/<\s*(br|\/p|\/li|\/h\d|\/div)\s*\/?>/gi, "\n")
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;|&rsquo;|&lsquo;/g, "'")
    .replace(/&ldquo;|&rdquo;/g, '"')
    .replace(/&ndash;|&mdash;/g, "-")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, 20_000);
}

export const countryName = (code: string) => {
  try {
    return new Intl.DisplayNames(["en"], { type: "region" }).of(code.toUpperCase()) ?? code;
  } catch {
    return code;
  }
};

/** Region words job boards use, by country. A job open to "APAC" is open to Bangladesh. */
const REGIONS: [RegExp, string[]][] = [
  [
    /apac|asia|asia[- ]pacific|south asia/i,
    "af am au bd bn bt cn fj hk id in jp kh kr kz la lk mm mn mo mv my np nz pg ph pk sg th tl tw uz vn".split(" "),
  ],
  [
    /emea|europe|\beu\b/i,
    "al at ba be bg by ch cy cz de dk ee es fi fr gb gr hr hu ie is it lt lu lv md me mk mt nl no pl pt ro rs se si sk ua uk".split(" "),
  ],
  [/emea|middle east|mena/i, "ae bh eg il iq ir jo kw lb om ps qa sa sy tr ye".split(" ")],
  [/emea|africa/i, "ao bf bi bj bw cd cg ci cm dz eg et gh gm ke ma mg mu mw mz na ng rw sd sn so tn tz ug za zm zw".split(" ")],
  [/latam|latin america|south america|central america/i, "ar bo br cl co cr do ec gt hn mx ni pa pe py sv uy ve".split(" ")],
  [/north america|\busa?\b|united states|canada/i, "us ca".split(" ")],
];

/**
 * Whether a remote job's location text lets someone in this country apply: open to anyone, naming the country, or
 * naming a region the country is in. An empty location counts as open, as both sources leave it empty for worldwide jobs.
 */
export function openToCountry(locationText: string, country: string): boolean {
  const text = locationText.trim();
  if (!text) return true;
  if (/anywhere|worldwide|global|international/i.test(text)) return true;
  const code = country.toLowerCase();
  const name = countryName(code);
  if (new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(text)) return true;
  return REGIONS.some(([re, codes]) => codes.includes(code) && re.test(text));
}

/**
 * Whether a job title is about the role: every word of a short role title, or most words of a long one, must appear
 * (or one of the role's keywords). Keyword search on these sources is loose; "software engineer" also returns
 * "product manager" posts, which shouldn't fill the user's list.
 */
export function titleMatches(jobTitle: string, q: Pick<SearchQuery, "title" | "keywords">): boolean {
  const want = [...new Set(tokenize(q.title))];
  if (want.length === 0) return true;
  const have = new Set(tokenize(jobTitle));
  const hits = want.filter((w) => have.has(w)).length;
  if (hits >= Math.min(want.length, Math.max(1, Math.ceil(want.length * 0.6)))) return true;
  const keys = q.keywords.flatMap((k) => tokenize(k));
  return hits >= 1 && keys.some((k) => have.has(k));
}

const PERIOD: Record<string, string> = {
  annual: "year",
  yearly: "year",
  year: "year",
  monthly: "month",
  month: "month",
  weekly: "week",
  daily: "day",
  hourly: "hour",
  hour: "hour",
};

// ---------------------------------------------------------------- Himalayas

type HimalayasJob = {
  title: string;
  companyName: string;
  description?: string;
  excerpt?: string;
  guid: string;
  applicationLink?: string;
  locationRestrictions?: string[];
  minSalary?: number | null;
  maxSalary?: number | null;
  currency?: string | null;
  salaryPeriod?: string | null;
  pubDate?: number;
  expiryDate?: number;
};

function himalayasLocation(restrictions: string[] | undefined, country: string) {
  if (!restrictions || restrictions.length === 0) return "Remote, worldwide";
  const name = countryName(country);
  if (restrictions.length > 8)
    return restrictions.includes(name)
      ? `Remote, open to ${name} and ${restrictions.length - 1} more countries`
      : `Remote, ${restrictions.length} countries`;
  return `Remote, ${restrictions.join(", ")}`;
}

export const himalayasProvider: JobProvider = {
  id: "himalayas",
  label: "Himalayas (remote, free)",
  free: true,
  enabled: () => enabledSources().has("himalayas"),
  async search(q) {
    const params = new URLSearchParams({ q: q.title, country: q.country.toUpperCase(), ai_training: "hide", sort: "relevant" });
    // Two pages of 20. The search counts the job as open to the country, including worldwide roles.
    const pages = await Promise.all(
      [1, 2].map((page) =>
        cachedJson<{ jobs?: HimalayasJob[] }>("himalayas", `https://himalayas.app/jobs/api/search?${params}&page=${page}`).catch((err) => {
          if (page === 1) throw err;
          return { jobs: [] };
        }),
      ),
    );
    const now = Date.now();
    return pages
      .flatMap((p) => p.jobs ?? [])
      .filter((j) => j.title && j.companyName && j.guid)
      .filter((j) => !j.expiryDate || j.expiryDate * 1000 > now)
      .filter((j) => titleMatches(j.title, q))
      .map((j): FoundJob => {
        const description = htmlToText(j.description) || j.excerpt || "";
        const period = j.salaryPeriod ? (PERIOD[j.salaryPeriod.toLowerCase()] ?? null) : null;
        return {
          source: "himalayas",
          externalId: j.guid.slice(0, 500),
          title: j.title,
          company: j.companyName,
          location: himalayasLocation(j.locationRestrictions, q.country),
          remote: true,
          description,
          // The job page on Himalayas is the source link their terms ask for; Apply uses their link unchanged.
          url: j.guid,
          applyUrl: j.applicationLink ?? j.guid,
          applyEmail: extractApplyEmail(description),
          salaryMin: j.minSalary ? Math.round(j.minSalary) : null,
          salaryMax: j.maxSalary ? Math.round(j.maxSalary) : null,
          salaryCurrency: j.minSalary || j.maxSalary ? (j.currency ?? "USD") : null,
          salaryPeriod: j.minSalary || j.maxSalary ? period : null,
          salaryEstimated: false,
          salaryText: null,
          via: "Himalayas",
          postedAt: j.pubDate ? new Date(j.pubDate * 1000) : null,
          deadline: j.expiryDate ? new Date(j.expiryDate * 1000) : null,
        };
      });
  },
};

// ---------------------------------------------------------------- Jobicy

type JobicyJob = {
  id: number;
  url: string;
  jobTitle: string;
  companyName: string;
  jobGeo?: string;
  jobDescription?: string;
  jobExcerpt?: string;
  pubDate?: string;
  expiryDate?: string | null;
  annualSalaryMin?: number | null;
  annualSalaryMax?: number | null;
  salaryCurrency?: string | null;
};

export const jobicyProvider: JobProvider = {
  id: "jobicy",
  label: "Jobicy (remote, free)",
  free: true,
  enabled: () => enabledSources().has("jobicy"),
  async search(q) {
    const params = new URLSearchParams({ count: "50", tag: q.title });
    const data = await cachedJson<{ jobs?: JobicyJob[] }>("jobicy", `https://jobicy.com/api/jobs?${params}`);
    const now = Date.now();
    return (data.jobs ?? [])
      .filter((j) => j.jobTitle && j.companyName && j.url)
      .filter((j) => !j.expiryDate || new Date(j.expiryDate).getTime() > now)
      .filter((j) => openToCountry(j.jobGeo ?? "", q.country))
      .filter((j) => titleMatches(j.jobTitle, q))
      .map((j): FoundJob => {
        const description = htmlToText(j.jobDescription) || j.jobExcerpt || "";
        const geo = (j.jobGeo ?? "").replace(/\s*,\s*/g, ", ").trim();
        return {
          source: "jobicy",
          externalId: String(j.id),
          title: htmlToText(j.jobTitle),
          company: htmlToText(j.companyName),
          location: geo && !/^anywhere$/i.test(geo) ? `Remote, ${geo.length > 120 ? `${geo.slice(0, 117)}…` : geo}` : "Remote, worldwide",
          remote: true,
          description,
          url: j.url,
          applyUrl: j.url,
          applyEmail: extractApplyEmail(description),
          salaryMin: j.annualSalaryMin ? Math.round(j.annualSalaryMin) : null,
          salaryMax: j.annualSalaryMax ? Math.round(j.annualSalaryMax) : null,
          salaryCurrency: j.annualSalaryMin || j.annualSalaryMax ? (j.salaryCurrency ?? "USD") : null,
          salaryPeriod: j.annualSalaryMin || j.annualSalaryMax ? "year" : null,
          salaryEstimated: false,
          salaryText: null,
          via: "Jobicy",
          postedAt: j.pubDate ? new Date(j.pubDate) : null,
          deadline: j.expiryDate ? new Date(j.expiryDate) : null,
        };
      });
  },
};
