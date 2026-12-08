import { fetchJson } from "../../lib/http.js";
import { parseSalary } from "../../lib/salary.js";
import { extractApplyEmail } from "../../lib/text.js";
import { parseRelativeDate, type FoundJob, type JobProvider } from "./types.js";

type SerpJob = {
  job_id: string;
  title: string;
  company_name: string;
  location?: string;
  via?: string;
  description?: string;
  share_link?: string;
  extensions?: string[];
  detected_extensions?: { posted_at?: string; salary?: string; work_from_home?: boolean; schedule_type?: string };
  apply_options?: { title: string; link: string }[];
};

/** Google for Jobs through SerpApi. Google for Jobs includes LinkedIn, Indeed, Glassdoor and company sites. */
export const serpApiProvider: JobProvider = {
  id: "google",
  label: "Google Jobs (SerpApi)",
  keyProvider: "serpapi",
  enabled: (ctx) => Boolean(ctx.keys.serpapi),
  async search(q, ctx) {
    const params = new URLSearchParams({
      engine: "google_jobs",
      q: q.remoteOnly ? `${q.title} remote` : q.title,
      hl: "en",
      api_key: ctx.keys.serpapi!.apiKey,
    });
    if (q.location && !q.remoteOnly) params.set("location", q.location);
    if (q.remoteOnly) params.set("ltype", "1");
    const data = await fetchJson<{ jobs_results?: SerpJob[]; error?: string }>(`https://serpapi.com/search.json?${params}`);
    if (data.error && !data.jobs_results) {
      if (/hasn't returned any results/i.test(data.error)) return [];
      throw new Error(`SerpApi: ${data.error}`);
    }
    return (data.jobs_results ?? []).map((r): FoundJob => {
      const salaryText =
        r.detected_extensions?.salary ??
        r.extensions?.find((e) => /\d/.test(e) && /[$£€₹৳]|\b(a|an|per)\s+(year|hour|month)\b/i.test(e)) ??
        null;
      const salary = parseSalary(salaryText);
      const postedText = r.detected_extensions?.posted_at ?? r.extensions?.find((e) => /ago|today|just posted/i.test(e));
      return {
        source: "google",
        externalId: r.job_id.slice(0, 500),
        title: r.title,
        company: r.company_name,
        location: r.location ?? null,
        remote: Boolean(r.detected_extensions?.work_from_home) || /remote|anywhere/i.test(r.location ?? ""),
        description: r.description ?? "",
        url: r.share_link ?? null,
        applyUrl: r.apply_options?.[0]?.link ?? r.share_link ?? null,
        applyEmail: extractApplyEmail(r.description),
        salaryMin: salary?.min ?? null,
        salaryMax: salary?.max ?? null,
        salaryCurrency: salary?.currency ?? null,
        salaryPeriod: salary?.period ?? null,
        salaryEstimated: false,
        salaryText,
        via: r.via?.replace(/^via\s+/i, "") ?? null,
        postedAt: parseRelativeDate(postedText),
      };
    });
  },
};
