import { fetchJson } from "../../lib/http.js";
import { extractApplyEmail } from "../../lib/text.js";
import type { FoundJob, JobProvider } from "./types.js";

type JSearchJob = {
  job_id: string;
  job_title: string;
  employer_name: string;
  job_publisher?: string;
  job_city?: string | null;
  job_state?: string | null;
  job_country?: string | null;
  job_location?: string | null;
  job_is_remote?: boolean;
  job_description?: string;
  job_apply_link?: string;
  job_google_link?: string;
  job_min_salary?: number | null;
  job_max_salary?: number | null;
  job_salary_currency?: string | null;
  job_salary_period?: string | null;
  job_salary?: string | null;
  job_posted_at_datetime_utc?: string | null;
};

const PERIOD: Record<string, string> = { YEAR: "year", MONTH: "month", WEEK: "week", DAY: "day", HOUR: "hour" };

/** JSearch (OpenWeb Ninja on RapidAPI): Google for Jobs plus LinkedIn, Indeed and Glassdoor listings. */
export const jsearchProvider: JobProvider = {
  id: "jsearch",
  label: "JSearch",
  keyProvider: "jsearch",
  enabled: (ctx) => Boolean(ctx.keys.jsearch),
  async search(q, ctx) {
    const query = q.location && !q.remoteOnly ? `${q.title} in ${q.location}` : q.title;
    const params = new URLSearchParams({ query, page: "1", num_pages: "1", date_posted: "week", country: q.country });
    if (q.remoteOnly) params.set("work_from_home", "true");
    const data = await fetchJson<{ data?: JSearchJob[] }>(`https://jsearch.p.rapidapi.com/search?${params}`, {
      headers: { "X-RapidAPI-Key": ctx.keys.jsearch!.apiKey, "X-RapidAPI-Host": "jsearch.p.rapidapi.com" },
    });
    return (data.data ?? []).map((r): FoundJob => {
      const location = r.job_location ?? ([r.job_city, r.job_state, r.job_country].filter(Boolean).join(", ") || null);
      return {
        source: "jsearch",
        externalId: r.job_id.slice(0, 500),
        title: r.job_title,
        company: r.employer_name,
        location,
        remote: Boolean(r.job_is_remote),
        description: r.job_description ?? "",
        url: r.job_google_link ?? r.job_apply_link ?? null,
        applyUrl: r.job_apply_link ?? null,
        applyEmail: extractApplyEmail(r.job_description),
        salaryMin: r.job_min_salary ? Math.round(r.job_min_salary) : null,
        salaryMax: r.job_max_salary ? Math.round(r.job_max_salary) : null,
        salaryCurrency: r.job_salary_currency ?? (r.job_min_salary ? "USD" : null),
        salaryPeriod: r.job_salary_period ? (PERIOD[r.job_salary_period] ?? null) : null,
        salaryEstimated: false,
        salaryText: r.job_salary ?? null,
        via: r.job_publisher ?? null,
        postedAt: r.job_posted_at_datetime_utc ? new Date(r.job_posted_at_datetime_utc) : null,
      };
    });
  },
};
