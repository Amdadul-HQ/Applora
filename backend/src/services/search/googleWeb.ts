import { createHash } from "node:crypto";
import { config } from "../../config.js";
import { fetchJson } from "../../lib/http.js";
import { looksLikeHiringPost, simpleParsePost } from "../../lib/postParse.js";
import { parseSalary } from "../../lib/salary.js";
import { extractApplyEmail, tokenize, truncate } from "../../lib/text.js";
import { countryName, titleMatches } from "./free.js";
import { parseRelativeDate, type FoundJob, type JobProvider, type SearchContext, type SearchQuery } from "./types.js";

/** One Google result. Serper and SerpApi both use these field names. */
export type OrganicResult = {
  title?: string;
  link?: string;
  snippet?: string;
  date?: string;
  source?: string;
};

const HIRING_WORDS = `("hiring" OR "we're hiring" OR "we are hiring" OR "job opening" OR "vacancy")`;
/** Job boards are already covered by Google Jobs, JSearch and Adzuna; their search pages aren't postings. */
const BOARDS = ["linkedin.com/jobs", "indeed.com", "glassdoor.com", "ziprecruiter.com", "monster.com", "simplyhired.com"];
const SOCIAL = ["linkedin.com/posts", "facebook.com", "x.com"];

/** "52 React Developer jobs in Dhaka", "Software Engineer Jobs | Wellfound" and similar listing pages are not one posting. */
const LISTING_PAGE =
  /\b\d[\d,]*\+?\s+(?:[\w-]+\s+){0,5}(?:jobs|vacancies|openings|positions)\b|\bjobs\s*(?:[|\-–—(]|$)|\bjobs\s+(?:from|in|near|for)\s/i;
/** Job boards' pages for a whole role or search: ycombinator.com/jobs/role/…, wellfound.com/role/…, …/jobs/search?q=… */
const LISTING_URL = /\/(?:jobs\/)?(?:role|roles|search|q-[^/]*|l-[^/]*)(?:\/[^/]*)?\/?(?:[?#].*)?$|\/jobs\/?(?:[?#].*)?$/i;
/** People asking for jobs, not offering one: "Is there any part time job vacancy for…", "Anyone hiring?". */
const QUESTION = /^(?:is there|are there|does anyone|do you|anyone|any (?:job|vacancy|opening|one)|can (?:anyone|someone|i)|how (?:to|do|can)|where (?:can|to)|looking for (?:a )?(?:job|work)\b)/i;

/** The searches a person would type into Google to find hiring posts for a role. */
export function googleQueries(q: SearchQuery): string[] {
  const title = `"${q.title.replace(/"/g, "").trim()}"`;
  // Without a city, the country keeps results local: Google's country setting alone still returns US posts.
  const place = q.remoteOnly ? "remote" : q.location ? q.location.replace(/"/g, "") : `"${countryName(q.country)}"`;
  const social = `(${SOCIAL.map((s) => `site:${s}`).join(" OR ")})`;
  const notBoards = BOARDS.map((s) => `-site:${s}`).join(" ");
  return [
    [HIRING_WORDS, title, place, social].filter(Boolean).join(" "),
    [HIRING_WORDS, title, place, notBoards].filter(Boolean).join(" "),
  ];
}

const SITE_SUFFIX = /\s*[|\-–—]\s*(LinkedIn|Facebook|X|Twitter|Instagram)\s*$/i;
const EMOJI = /[\p{Extended_Pictographic}\u{FE0F}*]/gu;

/**
 * Who posted and what the post says, read from Google's result title:
 * "Acme on LinkedIn: We're hiring…", "Acme hiring Frontend Engineer with React…", "WE ARE HIRING! | Acme".
 */
export function splitTitle(raw: string): { author: string | null; role: string | null; text: string } {
  const clean = raw.replace(EMOJI, "").replace(SITE_SUFFIX, "").replace(/\s+/g, " ").trim();
  const on = /^(.{2,80}?)\s+on\s+(?:LinkedIn|Facebook|X|Twitter)\s*[:\-–]\s*(.+)$/i.exec(clean);
  if (on) return { author: on[1]!.trim(), role: null, text: on[2]!.trim() };
  // Google writes Facebook and LinkedIn posts as "Company hiring Role with … in City …".
  const hiring = /^(.{2,60}?)\s+(?:is\s+|are\s+)?hiring[:!]?\s+(?:an?\s+)?(.+?)(?:\s+(?:with|in|at|for|to)\s.*|\s*\.{3}|…)?$/i.exec(clean);
  if (hiring && !/^(we|we're|we are|now|urgently|urgent)$/i.test(hiring[1]!.trim())) {
    return { author: hiring[1]!.trim(), role: hiring[2]!.trim(), text: clean };
  }
  const piped = /^(.*?\bhiring\b.*?)\s*\|\s*([^|]{2,60})$/i.exec(clean);
  if (piped) return { author: piped[2]!.trim(), role: null, text: piped[1]!.trim() };
  return { author: null, role: null, text: clean };
}

/** Role names written inside a post: "Position: PHP Developer", "looking for a skilled Front-End Developer to…". */
function rolesInText(text: string): string[] {
  // Stops at the next label ("… Vacancy: 3") so it isn't read into the title.
  const labelled = /\b(?:position|designation|post|role|job title)\s*[:\-–]\s*([^\n|.;!]{3,80}?)(?=\s+[A-Z][\w ]{1,20}:|[\n|.;!]|$)/gi;
  const lookingFor =
    /\blooking for (?:an?\s+)?(?:(?:skilled|talented|experienced|passionate|dedicated|motivated|senior|junior)\s+)*([\w+#./&()\- ]{3,60}?)(?=\s+(?:to|with|who|in|at|for|and)\b|[,.!;]|$)/gi;
  return [...text.matchAll(labelled), ...text.matchAll(lookingFor)].map((m) => m[1]!.trim());
}

/** The poster's name from a LinkedIn post link: linkedin.com/posts/natasha-bowman_senior… → "Natasha Bowman". */
export function linkedInPoster(link: string): string | null {
  const slug = /linkedin\.com\/posts\/([^_/]+)_/i.exec(link)?.[1];
  if (!slug) return null;
  const words = slug.split("-").filter((w) => w && !/\d/.test(w));
  return words.length ? words.map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" ") : null;
}

/** "Mohit Phogat -" → "Mohit Phogat"; a site's own name ("linkedin.com", "Facebook") isn't a company. */
const cleanName = (name: string | null | undefined) => {
  const n = (name ?? "").replace(/^[\s|:\-–—·•]+|[\s|:\-–—·•]+$/g, "").trim();
  return n && !/^(?:[\w-]+\.)?(?:linkedin|facebook|google|twitter|x)(?:\.com)?$/i.test(n) ? n : null;
};

const sharesWord = (a: string, b: Set<string>) => tokenize(a).some((t) => b.has(t));

/** Prefers a title read from the post that is about the searched role; falls back to the first usable one. */
function jobTitle(candidates: (string | null)[], q: SearchQuery): string {
  const roleWords = new Set(tokenize(q.title));
  const usable = candidates
    .map((c) => (c ?? "").replace(EMOJI, "").replace(/(?:^|\s)#\w+/g, "").replace(/\s*(?:\.{3}|…)$/, "").trim())
    .map((c) =>
      c
        .replace(/^(?:position|designation|post|role|job title)\s*[:\-–]\s*/i, "")
        // "Junior Developer job in Dhaka with Laravel and" → "Junior Developer"
        .replace(/\s+jobs?\s+(?:in|at|near)\b.*$/i, "")
        .replace(/\s+with\s+[^()]*$/i, "")
        .trim(),
    )
    .filter((c) => c.length >= 3 && c.length <= 120 && !/(?:^|\s)hiring!?$|^join our team|^(?:[\w-]+\s+)?(?:jobs?|vacanc(?:y|ies)|openings?)$/i.test(c));
  return usable.find((c) => sharesWord(c, roleWords)) ?? usable[0] ?? "";
}

/** Google's redirect links carry a session id that changes on every search; without it the link stays the same. */
export function stableLink(link: string): string {
  try {
    const u = new URL(link);
    for (const p of ["gsessionid", "sa", "ved", "usg", "ei"]) u.searchParams.delete(p);
    return u.toString();
  } catch {
    return link;
  }
}

/**
 * Google's redirect links encode the target differently on each search, so the same post would come back as new every
 * time. Those are keyed by what the result says instead; real links are kept as they are.
 */
export function postId(link: string, r: OrganicResult): string {
  if (!/^https?:\/\/(?:www\.)?google\.[a-z.]+\/goto/i.test(link)) return link.slice(0, 500);
  const text = `${r.title ?? ""}\n${r.snippet ?? ""}`.toLowerCase().replace(/\s+/g, " ").trim();
  return `google:${createHash("sha256").update(text).digest("hex").slice(0, 32)}`;
}

function pathOf(link: string): string {
  try {
    return new URL(link).pathname;
  } catch {
    return "";
  }
}

function siteName(link: string): string {
  try {
    const host = new URL(link).hostname.replace(/^www\./, "");
    return host === "google.com" ? "Google" : host;
  } catch {
    return "Google";
  }
}

function postedAt(date: string | undefined): Date | null {
  if (!date) return null;
  const relative = parseRelativeDate(date);
  if (relative) return relative;
  const parsed = Date.parse(date);
  return Number.isNaN(parsed) ? null : new Date(parsed);
}

/** A group's or profile's front page lists many posts; only a link to one post is a posting. */
const FRONT_PAGE = /^https?:\/\/(?:[\w-]+\.)?(?:facebook\.com\/groups\/[^/?#]+|linkedin\.com\/company\/[^/?#]+)\/?(?:[?#].*)?$/i;

export function toFoundJob(r: OrganicResult, q: SearchQuery): FoundJob | null {
  if (!r.link || !r.title || FRONT_PAGE.test(r.link)) return null;
  const { author, role, text } = splitTitle(r.title);
  // Google adds text it read from a post's picture as "OCR: …".
  const snippet = (r.snippet ?? "").replace(/\bOCR:\s*/g, "").trim();
  const body = [text, snippet].filter(Boolean).join("\n");
  if (!looksLikeHiringPost(body) || LISTING_PAGE.test(r.title) || QUESTION.test(text)) return null;
  if (!r.link.includes("google.com/goto") && LISTING_URL.test(pathOf(r.link))) return null;

  const parsed = simpleParsePost(body);
  const title = jobTitle([role, ...rolesInText(body), parsed.title, simpleParsePost(snippet).title, text], q);
  // Google matches words anywhere on the page; a "Technical Recruiter" post that mentions engineers isn't the role.
  if (!title || !(titleMatches(title, q) || titleMatches(body, q))) return null;
  const link = stableLink(r.link);
  const city = q.location ? (q.location.split(/[,(|]/)[0] ?? "").trim() : "";
  const site = siteName(link);
  // A place isn't a company: "Junior Software Engineer job opening at Bangladesh …".
  const places = new Set([countryName(q.country), city].map((p) => p.toLowerCase()).filter(Boolean));
  const notPlace = (n: string | null) => (n && !places.has(n.toLowerCase()) ? n : null);
  // Generic names ("Facebook", "Unknown") keep postings from different employers apart when deduplicating.
  const company =
    notPlace(cleanName(author)) ??
    notPlace(cleanName(parsed.company)) ??
    cleanName(linkedInPoster(link)) ??
    notPlace(cleanName(r.source)) ??
    (/facebook\.com$/.test(site) ? "Facebook" : /linkedin\.com$/.test(site) ? "LinkedIn" : site === "Google" ? "Unknown" : site);
  const remote = /\bremote\b|work from home|\bwfh\b/i.test(body);
  const location = city && body.toLowerCase().includes(city.toLowerCase()) ? q.location : remote ? "Remote" : parsed.location;
  const salary = parseSalary(parsed.salaryText ?? body);

  return {
    source: "google_web",
    externalId: postId(link, r),
    title: truncate(title, 200),
    company: truncate(company, 200),
    location,
    remote,
    description: body,
    url: link,
    applyUrl: parsed.applyUrl ?? link,
    applyEmail: extractApplyEmail(body),
    salaryMin: salary?.min ?? null,
    salaryMax: salary?.max ?? null,
    salaryCurrency: salary?.currency ?? null,
    salaryPeriod: salary?.period ?? null,
    salaryEstimated: false,
    salaryText: parsed.salaryText,
    via: r.source ?? site,
    postedAt: postedAt(r.date),
  };
}

/** Serper.dev: Google web results as JSON, 1 credit per search. */
async function serperSearch(apiKey: string, query: string, country: string, recent: boolean): Promise<OrganicResult[]> {
  const data = await fetchJson<{ organic?: OrganicResult[]; message?: string }>("https://google.serper.dev/search", {
    method: "POST",
    headers: { "X-API-KEY": apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({ q: query, gl: country.toLowerCase(), hl: "en", ...(recent ? { tbs: "qdr:m" } : {}) }),
  });
  if (!data.organic && data.message) throw new Error(`Serper: ${data.message}`);
  return data.organic ?? [];
}

/** SerpApi's Google engine, used when Serper isn't set up. */
async function serpApiSearch(apiKey: string, query: string, country: string, recent: boolean): Promise<OrganicResult[]> {
  const params = new URLSearchParams({ engine: "google", q: query, hl: "en", gl: country.toLowerCase(), api_key: apiKey });
  if (recent) params.set("tbs", "qdr:m");
  const data = await fetchJson<{ organic_results?: OrganicResult[]; error?: string }>(`https://serpapi.com/search.json?${params}`);
  if (data.error && !data.organic_results) {
    if (/hasn't returned any results/i.test(data.error)) return [];
    throw new Error(`SerpApi: ${data.error}`);
  }
  return data.organic_results ?? [];
}

/** Which Google search key a user's searches run on: Applora's Serper key first, else SerpApi (theirs or the platform's). */
export function googleSearchKey(ctx: SearchContext): { kind: "serper" | "serpapi"; apiKey: string; own: boolean } | null {
  if (config.SERPER_API_KEY) return { kind: "serper", apiKey: config.SERPER_API_KEY, own: false };
  const serp = ctx.keys.serpapi;
  return serp ? { kind: "serpapi", apiKey: serp.apiKey, own: serp.source === "own" } : null;
}

/** One Google web search. `recent` keeps it to the last month, for hiring posts. */
export function googleSearch(
  key: NonNullable<ReturnType<typeof googleSearchKey>>,
  query: string,
  country: string,
  opts: { recent?: boolean } = {},
): Promise<OrganicResult[]> {
  return key.kind === "serper"
    ? serperSearch(key.apiKey, query, country, opts.recent ?? false)
    : serpApiSearch(key.apiKey, query, country, opts.recent ?? false);
}

/**
 * Hiring posts found the way a person finds them: Google searches like `"hiring" "React Developer" Dhaka site:facebook.com`.
 * Two searches per run (social posts, then the rest of the web) on Applora's Serper key, or on SerpApi without one.
 */
export const googleWebProvider: JobProvider = {
  id: "google_web",
  label: "Google Search (hiring posts)",
  // Serper is the platform's own key; only the SerpApi fallback can run on a user's key.
  keyProvider: config.SERPER_API_KEY ? undefined : "serpapi",
  enabled: (ctx) => Boolean(config.SERPER_API_KEY || ctx.keys.serpapi),
  async search(q, ctx) {
    const key = googleSearchKey(ctx);
    if (!key) return [];
    const results = await Promise.all(googleQueries(q).map((query) => googleSearch(key, query, q.country, { recent: true })));
    const seen = new Set<string>();
    const found: FoundJob[] = [];
    for (const r of results.flat()) {
      const job = toFoundJob(r, q);
      if (!job || seen.has(job.externalId)) continue;
      seen.add(job.externalId);
      found.push(job);
    }
    return found;
  },
};
