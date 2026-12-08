import { config } from "../../config.js";
import { fetchJson } from "../../lib/http.js";
import { parseSalary } from "../../lib/salary.js";
import { looksLikeHiringPost, simpleParsePost } from "../../lib/postParse.js";
import { extractApplyEmail, truncate } from "../../lib/text.js";
import type { FoundJob, JobProvider } from "./types.js";

type Tweet = {
  id: string;
  text: string;
  author_id: string;
  created_at?: string;
  entities?: { urls?: { expanded_url?: string; unwound_url?: string }[] };
};
type XUser = { id: string; name: string; username: string };

/**
 * Hiring posts on X from the last 7 days. X bills each post read (about $0.005),
 * so this runs only when the app has a bearer token or the user connected X.
 */
export const xProvider: JobProvider = {
  id: "x",
  label: "X (Twitter)",
  enabled: (ctx) => Boolean(ctx.xUserToken || config.X_BEARER_TOKEN),
  async search(q, ctx) {
    const token = ctx.xUserToken ?? config.X_BEARER_TOKEN;
    if (!token) return [];
    const title = q.title.replace(/"/g, "");
    const query = `("hiring" OR "we're hiring" OR "now hiring" OR "job opening") "${title}" -is:retweet -is:reply lang:en`;
    const params = new URLSearchParams({
      query,
      max_results: "25",
      "tweet.fields": "created_at,author_id,entities",
      expansions: "author_id",
      "user.fields": "name,username",
    });
    const data = await fetchJson<{ data?: Tweet[]; includes?: { users?: XUser[] } }>(`https://api.x.com/2/tweets/search/recent?${params}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const users = new Map((data.includes?.users ?? []).map((u) => [u.id, u]));
    // Search matches words, not meaning: "we're definitely not hiring" comes back too.
    return (data.data ?? [])
      .filter((t) => looksLikeHiringPost(t.text))
      .map((t): FoundJob => {
        const author = users.get(t.author_id);
        const link = t.entities?.urls?.map((u) => u.unwound_url ?? u.expanded_url).find(Boolean) ?? null;
        const salary = parseSalary(t.text);
        const url = author ? `https://x.com/${author.username}/status/${t.id}` : `https://x.com/i/status/${t.id}`;
        return {
          source: "x",
          externalId: t.id,
          // The title comes from the post itself. Using the searched role title made every post score as a perfect title match.
          title: truncate(simpleParsePost(t.text).title || t.text.split("\n")[0]!.trim() || "Post on X", 200),
          company: author?.name ?? "Post on X",
          location: /remote/i.test(t.text) ? "Remote" : null,
          remote: /remote/i.test(t.text),
          description: t.text,
          url,
          applyUrl: link ?? url,
          applyEmail: extractApplyEmail(t.text),
          salaryMin: salary?.min ?? null,
          salaryMax: salary?.max ?? null,
          salaryCurrency: salary?.currency ?? null,
          salaryPeriod: salary?.period ?? null,
          salaryEstimated: false,
          salaryText: null,
          via: author ? `@${author.username} on X` : "X",
          postedAt: t.created_at ? new Date(t.created_at) : null,
        };
      });
  },
};
