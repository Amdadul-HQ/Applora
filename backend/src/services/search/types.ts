import type { NewJob } from "../../db/schema.js";
import type { Access } from "../userKeys.js";

export type SearchQuery = {
  title: string;
  keywords: string[];
  location: string | null;
  country: string;
  remoteOnly: boolean;
};

export type FoundJob = Omit<NewJob, "id" | "createdAt" | "updatedAt" | "importedBy">;

export type SearchContext = { keys: Access["keys"]; xUserToken?: string };

export interface JobProvider {
  id: FoundJob["source"];
  /** Which user key the provider runs on. X uses the app token or the user's X login instead. */
  keyProvider?: "serpapi" | "jsearch" | "adzuna";
  /** Needs no key and costs nothing, so it runs on every search and never counts toward search caps. */
  free?: boolean;
  label: string;
  enabled(ctx: SearchContext): boolean;
  search(q: SearchQuery, ctx: SearchContext): Promise<FoundJob[]>;
}

/** Turns "3 days ago" or "12 hours ago" into a date. */
export function parseRelativeDate(text: string | undefined | null, now = new Date()): Date | null {
  if (!text) return null;
  const m = /(\d+)\+?\s*(minute|hour|day|week|month)s?\s+ago/i.exec(text);
  if (!m) return /just posted|today/i.test(text) ? now : null;
  const n = Number(m[1]);
  const unit = m[2]!.toLowerCase();
  const ms = { minute: 60_000, hour: 3_600_000, day: 86_400_000, week: 604_800_000, month: 2_592_000_000 }[unit] ?? 0;
  return new Date(now.getTime() - n * ms);
}
