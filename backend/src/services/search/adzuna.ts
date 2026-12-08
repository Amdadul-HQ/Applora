import { fetchJson } from "../../lib/http.js";
import { extractApplyEmail } from "../../lib/text.js";
import type { FoundJob, JobProvider } from "./types.js";

const CURRENCY: Record<string, string> = {
  gb: "GBP",
  us: "USD",
  ca: "CAD",
  au: "AUD",
  nz: "NZD",
  in: "INR",
  sg: "SGD",
  za: "ZAR",
  br: "BRL",
  mx: "MXN",
  pl: "PLN",
  ch: "CHF",
  de: "EUR",
  fr: "EUR",
  nl: "EUR",
  it: "EUR",
  es: "EUR",
  at: "EUR",
  be: "EUR",
};
const SUPPORTED = new Set(Object.keys(CURRENCY));

type AdzunaJob = {
  id: string;
  title: string;
  company?: { display_name?: string };
  location?: { display_name?: string };
  description?: string;
  redirect_url?: string;
  salary_min?: number;
  salary_max?: number;
  salary_is_predicted?: string | number;
  created?: string;
};

const strip = (html: string) =>
  html
    .replace(/<[^<>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");

/** Adzuna: listings with posted or predicted salaries. Predicted ones are flagged as estimates. */
export const adzunaProvider: JobProvider = {
  id: "adzuna",
  label: "Adzuna",
  keyProvider: "adzuna",
  enabled: (ctx) => Boolean(ctx.keys.adzuna?.appId),
  async search(q, ctx) {
    const country = SUPPORTED.has(q.country) ? q.country : "us";
    const params = new URLSearchParams({
      app_id: ctx.keys.adzuna!.appId!,
      app_key: ctx.keys.adzuna!.apiKey,
      what: q.remoteOnly ? `${q.title} remote` : q.title,
      results_per_page: "30",
      max_days_old: "14",
      "content-type": "application/json",
    });
    if (q.location && !q.remoteOnly) params.set("where", q.location);
    const data = await fetchJson<{ results?: AdzunaJob[] }>(`https://api.adzuna.com/v1/api/jobs/${country}/search/1?${params}`);
    return (data.results ?? []).map((r): FoundJob => {
      const description = strip(r.description ?? "");
      return {
        source: "adzuna",
        externalId: String(r.id),
        title: strip(r.title),
        company: r.company?.display_name ?? "Unknown company",
        location: r.location?.display_name ?? null,
        remote: /remote/i.test(`${r.title} ${description}`),
        description,
        url: r.redirect_url ?? null,
        applyUrl: r.redirect_url ?? null,
        applyEmail: extractApplyEmail(description),
        salaryMin: r.salary_min ? Math.round(r.salary_min) : null,
        salaryMax: r.salary_max ? Math.round(r.salary_max) : null,
        salaryCurrency: r.salary_min || r.salary_max ? (CURRENCY[country] ?? null) : null,
        salaryPeriod: r.salary_min || r.salary_max ? "year" : null,
        salaryEstimated: String(r.salary_is_predicted) === "1",
        salaryText: null,
        via: "Adzuna",
        postedAt: r.created ? new Date(r.created) : null,
      };
    });
  },
};
