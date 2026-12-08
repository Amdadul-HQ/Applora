import { createHash } from "node:crypto";
/** Only starts a match at the beginning of a run of address characters, so long runs without "@" stay linear. */
const EMAIL_RE = /(?<![A-Z0-9._%+-])[A-Z0-9._%+-]{1,64}@[A-Z0-9.-]{1,253}\.[A-Z]{2,24}/gi;
const IGNORED_EMAIL = /(noreply|no-reply|donotreply|example\.com|sentry|wixpress|\.png|\.jpg)/i;

/** Addresses for other purposes, which a CV should never go to. */
const OTHER_PURPOSE =
  /^(accessibility|accommodations?|privacy|support|help|info|sales|press|media|security|abuse|legal|billing|marketing|partners?|feedback|complaints?|webmaster|admin)@/;
const APPLY_PREFIX = /^(jobs?|careers?|hr|hiring|recruit\w*|talent|apply|applications?|cv|resumes?|people|vacanc\w*)(?=[._@-])/;
const APPLY_CUE =
  /\b(send|email|e-mail|mail|apply|submit|forward|share|drop)\b[^.\n]{0,40}$|\b(cv|resume|résumé|application)s?\b[^.\n]{0,25}$/i;
const OTHER_CUE =
  /\b(accommodation|accessibility|privacy|question|support|complain|feedback|unsubscribe|press|media|sales)\w*\b[^.\n]{0,40}$/i;

/**
 * Finds the most likely application email in a job description. Each address is scored by its wording and what comes
 * just before it, so "send your CV to hr@acme.com" wins over "for accommodations contact accessibility@acme.com".
 */
export function extractApplyEmail(text: string | null | undefined): string | null {
  if (!text) return null;
  let best: { email: string; score: number } | null = null;
  for (const m of text.matchAll(EMAIL_RE)) {
    const email = m[0].replace(/[.,;:]+$/, "").toLowerCase();
    if (IGNORED_EMAIL.test(email)) continue;
    const before = text.slice(Math.max(0, m.index! - 80), m.index!);
    let score = 0;
    if (APPLY_PREFIX.test(email)) score += 2;
    if (APPLY_CUE.test(before)) score += 3;
    if (OTHER_PURPOSE.test(email)) score -= 4;
    if (OTHER_CUE.test(before)) score -= 4;
    if (!best || score > best.score) best = { email, score };
  }
  // An address that only appears in a "for other questions" sentence isn't an application address.
  return best && best.score > -3 ? best.email : null;
}

const STOP = new Set(
  "a an and are as at be by for from has have in is it its of on or our the to we will with you your this that who what job role team work experience years year".split(
    " ",
  ),
);

/** Job-title words that mean the same thing, so "React Developer" matches "Frontend Engineer". */
const SYNONYMS: Record<string, string> = {
  developer: "engineer",
  dev: "engineer",
  programmer: "engineer",
  swe: "engineer",
  "front-end": "frontend",
  "back-end": "backend",
  "full-stack": "fullstack",
  fullstack: "fullstack",
  reactjs: "react",
  "react.js": "react",
  nodejs: "node.js",
  node: "node.js",
  js: "javascript",
  ts: "typescript",
};

export function tokenize(text: string): string[] {
  return (
    text
      .toLowerCase()
      .replace(/front\s+end/g, "frontend")
      .replace(/back\s+end/g, "backend")
      .replace(/full\s+stack/g, "fullstack")
      // Letters and marks of every script, so Bengali, Hindi or Arabic titles keep their words.
      .replace(/[^\p{L}\p{M}\p{N}+#.\s-]/gu, " ")
      .split(/\s+/)
      .map((t) => t.replace(/^[.-]+|[.-]+$/g, ""))
      .map((t) => SYNONYMS[t] ?? t)
      .filter((t) => t.length > 1 && !STOP.has(t))
  );
}

const LEGAL_SUFFIX = /\s+(inc|llc|ltd|limited|corp|corporation|co|company|gmbh|plc|pvt|private|pte|sa|ag|bv|lp|llp)$/;

/** A company name for comparing: lower case, punctuation removed, and legal endings ("Ltd", "Pvt Ltd") dropped only at the end. */
export function normalizeCompany(name: string): string {
  let n = name
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim();
  for (let prev = ""; prev !== n;) {
    prev = n;
    n = n.replace(LEGAL_SUFFIX, "").trim();
  }
  return n;
}

/** Names that don't identify a company, so they can't be used to share research or merge postings. */
export const isGenericCompany = (key: string) =>
  !key || /^(unknown|unknown company|confidential|company|post on x|facebook|facebook group|linkedin|hiring|n a|na)$/.test(key);

export function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** An email address that is safe to send to, or null. Used for values that came from AI output or other untrusted text. */
export function safeEmail(value: string | null | undefined): string | null {
  const v = value?.trim().toLowerCase();
  return v && v.length <= 254 && /^[a-z0-9._%+-]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,24}$/.test(v) ? v : null;
}

/** An http(s) link, or null. Blocks javascript:, data: and file: links from reaching an "Apply" button. */
export function safeHttpUrl(value: string | null | undefined): string | null {
  const v = value?.trim();
  if (!v) return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

/** A short, stable tag for a user, used to keep jobs that came from a user's own sources separate from everyone else's. */
export const ownerTag = (userId: string) => createHash("sha256").update(`owner|${userId}`).digest("hex").slice(0, 16);
