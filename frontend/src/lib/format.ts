import type { ApplicationStatus, InterviewKind, Stage } from "./types";

export function timeAgo(iso: string | null | undefined): string {
  if (!iso) return "";
  const diff = Date.now() - new Date(iso).getTime();
  const m = Math.round(diff / 60_000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  if (d < 30) return `${d} day${d === 1 ? "" : "s"} ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

export const formatDate = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "";

/** How a deadline reads to the user, and how urgent it is. */
export function deadlineInfo(iso: string | null | undefined, now = new Date()) {
  if (!iso) return null;
  const d = new Date(iso);
  const days = Math.floor((d.getTime() - now.getTime()) / 86_400_000);
  const date = d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(d.getUTCFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
    timeZone: "UTC",
  });
  if (d.getTime() < now.getTime()) return { label: `Closed ${date}`, tone: "bad" as const, closed: true };
  if (days < 1) return { label: "Closes today", tone: "bad" as const, closed: false };
  if (days < 3) return { label: `Closes in ${days + 1} days`, tone: "warn" as const, closed: false };
  return { label: `Apply by ${date}`, tone: "neutral" as const, closed: false };
}

export const formatBytes = (n: number) => (n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

export const SOURCE_LABEL: Record<string, string> = {
  google: "Google Jobs",
  jsearch: "JSearch",
  adzuna: "Adzuna",
  x: "X",
  manual: "Imported",
  facebook: "Facebook",
  himalayas: "Himalayas",
  jobicy: "Jobicy",
  google_web: "Google Search",
};

export const EMAIL_KIND_LABEL: Record<"recruiter" | "company" | "person", string> = {
  recruiter: "Recruiter",
  company: "Company",
  person: "Person at company",
};

export const PROVIDER_LABEL: Record<string, string> = { gmail: "Gmail", outlook: "Outlook", smtp: "SMTP" };

export function scoreTone(score: number) {
  if (score >= 75) return { label: "Strong match", text: "text-good", ring: "#12805c", bg: "bg-good-soft" };
  if (score >= 50) return { label: "Good match", text: "text-warn", ring: "#c98a1a", bg: "bg-warn-soft" };
  return { label: "Weak match", text: "text-muted-foreground", ring: "#a7adb8", bg: "bg-paper" };
}

// ---------------------------------------------------------------- pipeline

export const STAGE_LABEL: Record<Stage, string> = {
  applied: "Applied",
  replied: "Replied",
  interviewing: "Interviewing",
  offer: "Offer",
  accepted: "Accepted",
  rejected: "Rejected",
  withdrawn: "Withdrawn",
};
export const STAGE_TONE = {
  applied: "neutral",
  replied: "info",
  interviewing: "signal",
  offer: "good",
  accepted: "good",
  rejected: "bad",
  withdrawn: "neutral",
} as const;
export const OPEN_STAGES: Stage[] = ["applied", "replied", "interviewing", "offer"];
export const CLOSED_STAGES: Stage[] = ["accepted", "rejected", "withdrawn"];
export const ALL_STAGES: Stage[] = [...OPEN_STAGES, ...CLOSED_STAGES];

/** The one word for where an application is, used the same way on every page. */
export const DELIVERY_LABEL: Record<ApplicationStatus, string> = {
  draft: "Draft",
  queued: "Sending soon",
  sending: "Sending",
  sent: "Sent",
  failed: "Failed",
};
export const DELIVERY_TONE = { draft: "neutral", queued: "info", sending: "info", sent: "good", failed: "bad" } as const;

export const INTERVIEW_KIND_LABEL: Record<InterviewKind, string> = {
  phone: "Phone call",
  video: "Video call",
  onsite: "On site",
  assessment: "Assessment",
  other: "Other",
};

export const formatDateTime = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** "Today", "Tomorrow", "3 days overdue", "in 5 days". */
export function followUpInfo(iso: string | null | undefined, now = new Date()) {
  if (!iso) return null;
  const start = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((start(new Date(iso)) - start(now)) / 86_400_000);
  if (days < 0) return { label: `Follow up: ${-days} day${days === -1 ? "" : "s"} overdue`, tone: "bad" as const, due: true };
  if (days === 0) return { label: "Follow up today", tone: "warn" as const, due: true };
  if (days === 1) return { label: "Follow up tomorrow", tone: "neutral" as const, due: false };
  return { label: `Follow up in ${days} days`, tone: "neutral" as const, due: false };
}

/** A date for an <input type="date">, in the user's own time zone. */
export const toDateInput = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
