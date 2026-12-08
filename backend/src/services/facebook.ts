import { and, eq } from "drizzle-orm";
import { config, devMode, features } from "../config.js";
import { db } from "../db/index.js";
import { facebookPages, users, type FacebookPage, type User } from "../db/schema.js";
import { randomToken } from "../lib/crypto.js";
import { badRequest } from "../lib/errors.js";
import { ingestPosts, textId, type IngestSummary, type RawPost } from "./postFilter.js";

// ---------------------------------------------------------------- public Pages (Graph API)

export const PAGE_LIMIT = { free: 3, pro: 25 } as const;

/** Meta hasn't approved the app to read this Page yet. */
export class FacebookApprovalError extends Error {}

export const APPROVAL_MESSAGE =
  "Waiting for Meta to approve Applora's Page Public Content Access. Until then, only Pages the app's own developers manage can be read.";

/** Turns a Page link, username or ID into the reference the Graph API takes. Groups are refused: Meta doesn't allow reading them. */
export function parsePageInput(input: string): { ref: string; url: string } {
  const raw = input.trim();
  if (!raw) throw badRequest("Paste a Facebook Page link.");
  if (/facebook\.com\/groups\//i.test(raw) || /fb\.com\/groups\//i.test(raw)) {
    throw badRequest("That's a group. Meta doesn't let apps read groups, so use the email option below for groups.");
  }
  if (/^[A-Za-z0-9.]{3,80}$/.test(raw)) return { ref: raw, url: `https://www.facebook.com/${raw}` };
  let url: URL;
  try {
    url = new URL(raw.startsWith("http") ? raw : `https://${raw}`);
  } catch {
    throw badRequest("That doesn't look like a Facebook Page link.");
  }
  if (!/(^|\.)(facebook\.com|fb\.com)$/i.test(url.hostname)) throw badRequest("Use a link to a facebook.com Page.");
  const id = url.searchParams.get("id");
  if (url.pathname.startsWith("/profile.php") && id && /^\d+$/.test(id))
    return { ref: id, url: `https://www.facebook.com/profile.php?id=${id}` };
  const first = url.pathname.split("/").filter(Boolean)[0];
  if (!first || ["pages", "people", "watch", "events", "marketplace", "share"].includes(first.toLowerCase())) {
    // /pages/Name/12345 links carry the numeric ID at the end.
    const numeric = url.pathname.match(/(\d{6,})/)?.[1];
    if (numeric) return { ref: numeric, url: url.toString() };
    throw badRequest("Use the Page's main link, for example https://www.facebook.com/BdjobsOfficial.");
  }
  return { ref: first, url: `https://www.facebook.com/${first}` };
}

type GraphError = { error?: { message?: string; code?: number; type?: string } };

async function graph<T>(path: string, params: Record<string, string> = {}): Promise<T> {
  if (!features.facebookPages) throw new Error("Facebook Pages aren't set up on this server.");
  const q = new URLSearchParams({ ...params, access_token: `${config.FACEBOOK_APP_ID}|${config.FACEBOOK_APP_SECRET}` });
  const res = await fetch(`https://graph.facebook.com/${config.FACEBOOK_GRAPH_VERSION}/${path}?${q}`, {
    signal: AbortSignal.timeout(20_000),
  });
  const body = (await res.json().catch(() => ({}))) as T & GraphError;
  if (!res.ok || body.error) {
    const e = body.error ?? {};
    // Codes 10 and 200 mean the feature or permission isn't approved for this app.
    if (e.code === 10 || e.code === 200 || /Page Public Content Access|pages_read_engagement|must be reviewed/i.test(e.message ?? "")) {
      throw new FacebookApprovalError(e.message ?? "Not approved");
    }
    if (e.code === 803 || res.status === 404) throw badRequest("Facebook couldn't find that Page. Check the link.");
    throw new Error(`Facebook answered: ${e.message ?? res.status}`);
  }
  return body as T;
}

export async function resolvePage(ref: string) {
  return graph<{ id: string; name: string; link?: string }>(encodeURIComponent(ref), { fields: "id,name,link" });
}

async function pagePosts(pageId: string, since: Date | null) {
  const params: Record<string, string> = { fields: "id,message,created_time,permalink_url", limit: "25" };
  if (since) params.since = String(Math.floor(since.getTime() / 1000) - 3600);
  const data = await graph<{ data?: { id: string; message?: string; created_time?: string; permalink_url?: string }[] }>(
    `${encodeURIComponent(pageId)}/posts`,
    params,
  );
  return (data.data ?? []).filter((p) => p.message && p.message.trim().length > 0);
}

/** Fetches new posts from one followed Page and runs them through the post checker. */
export async function fetchPage(page: FacebookPage): Promise<IngestSummary & { error?: string }> {
  const [user] = await db.select({ id: users.id, plan: users.plan }).from(users).where(eq(users.id, page.userId));
  if (!user) return { checked: 0, added: 0, skipped: {} };
  try {
    let ref = page.pageRef;
    let name = page.name;
    if (!/^\d+$/.test(ref)) {
      const resolved = await resolvePage(ref);
      ref = resolved.id;
      name = resolved.name;
    }
    const posts = await pagePosts(ref, page.lastFetchedAt);
    const raw: RawPost[] = posts.map((p) => ({
      externalId: p.id,
      text: p.message!,
      url: p.permalink_url ?? `https://www.facebook.com/${p.id}`,
      postedAt: p.created_time ? new Date(p.created_time) : null,
      sourceName: name,
    }));
    const summary = await ingestPosts(user, "facebook_page", raw);
    const newest = raw.reduce<Date | null>((m, p) => (p.postedAt && (!m || p.postedAt > m) ? p.postedAt : m), page.lastPostAt);
    await db
      .update(facebookPages)
      .set({ pageRef: ref, name, lastFetchedAt: new Date(), lastAttemptAt: new Date(), lastPostAt: newest, lastError: null })
      .where(eq(facebookPages.id, page.id));
    return summary;
  } catch (err) {
    const message = err instanceof FacebookApprovalError ? APPROVAL_MESSAGE : err instanceof Error ? err.message : String(err);
    // lastFetchedAt stays where it was: the next successful fetch asks for everything since then, so nothing is skipped.
    await db
      .update(facebookPages)
      .set({ lastAttemptAt: new Date(), lastError: message.slice(0, 300) })
      .where(eq(facebookPages.id, page.id));
    return { checked: 0, added: 0, skipped: {}, error: message };
  }
}

// ---------------------------------------------------------------- groups by forwarded email

/** The user's personal address for forwarded Facebook group emails, created on first use. */
export async function inboundAddress(user: Pick<User, "id" | "inboundToken">): Promise<string | null> {
  let token = user.inboundToken;
  if (!token) {
    token = randomToken(12)
      .replace(/[^A-Za-z0-9]/g, "")
      .slice(0, 16)
      .toLowerCase();
    await db
      .update(users)
      .set({ inboundToken: token })
      .where(and(eq(users.id, user.id)));
  }
  const domain = config.INBOUND_EMAIL_DOMAIN ?? (devMode ? "inbound.applora.local" : null);
  return domain ? `${config.INBOUND_EMAIL_USER}+${token}@${domain}` : null;
}

export type InboundEmail = {
  to: string[];
  from: string;
  subject: string;
  text: string;
  html: string;
  date: Date | null;
  messageId: string | null;
};

const decodeEntities = (s: string) =>
  s
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));

export function htmlToText(html: string) {
  return decodeEntities(
    html
      .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|tr|li|h\d)>/gi, "\n")
      .replace(/<[^<>]+>/g, ""),
  )
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n\s*\n+/g, "\n\n")
    .trim();
}

/** Facebook's footer lines that aren't part of the post. */
const FOOTER =
  /^(reply to this email|view on facebook|see (?:post|all)|this message was sent to|unsubscribe|to (?:stop receiving|unsubscribe)|you(?:'re| are) receiving this|meta platforms|facebook,? inc|manage (?:notifications|email))/i;

/** Pulls the post out of a Facebook group notification email. */
export function postFromEmail(mail: InboundEmail): RawPost | null {
  const body = mail.text?.trim() ? mail.text : htmlToText(mail.html ?? "");
  const lines: string[] = [];
  for (const line of body.split("\n")) {
    if (FOOTER.test(line.trim())) break;
    lines.push(line);
  }
  const text = lines.join("\n").trim();
  if (text.length < 20) return null;
  const linkSource = `${mail.html ?? ""}\n${mail.text ?? ""}`;
  const url =
    linkSource.match(/https?:\/\/(?:www\.|m\.)?facebook\.com\/groups\/[^\s"'<>)]+/i)?.[0]?.replace(/&amp;/g, "&") ??
    linkSource.match(/https?:\/\/(?:www\.|m\.)?facebook\.com\/[^\s"'<>)]+/i)?.[0]?.replace(/&amp;/g, "&") ??
    null;
  const postId = url?.match(/(?:posts|permalink)\/(\d+)/)?.[1];
  // "New post in Dhaka Jobs", "Rahim posted in Dhaka Jobs", "[Dhaka Jobs] ..."
  const group =
    mail.subject.match(/(?:new post|posted|shared a post|new activity) in (.+?)(?:[:.!]|$)/i)?.[1] ??
    mail.subject.match(/^\[(.+?)\]/)?.[1] ??
    null;
  return {
    externalId: postId ?? textId(text, url),
    text,
    url: url ? url.split("?")[0]! : null,
    postedAt: mail.date ?? new Date(),
    sourceName: group?.trim() ?? "Facebook group",
  };
}

/**
 * True when the sender address (not the display name) is at facebookmail.com. Reads the address inside <...> when there is
 * one, so '"a@facebookmail.com" <x@evil.tld>' and 'x@facebookmail.com.evil.tld' are both refused.
 */
export function isFromFacebook(from: string): boolean {
  const angle = [...from.matchAll(/<([^<>]*)>/g)].pop()?.[1];
  const address = (angle ?? from).trim().toLowerCase();
  return /^[^@\s<>"]+@(?:[a-z0-9-]+\.)*facebookmail\.com$/.test(address);
}

/** Handles one forwarded email for the user whose token is in the recipient address. */
export async function handleInboundEmail(mail: InboundEmail): Promise<{ status: string; summary?: IngestSummary }> {
  const token = mail.to
    .map((t) => t.match(/\+([a-z0-9]{8,32})@/i)?.[1] ?? null)
    .find(Boolean)
    ?.toLowerCase();
  if (!token) return { status: "no_recipient" };
  const [user] = await db
    .select({ id: users.id, plan: users.plan, verified: users.emailVerifiedAt })
    .from(users)
    .where(eq(users.inboundToken, token));
  if (!user || !user.verified) return { status: "unknown_recipient" };
  if (!isFromFacebook(mail.from)) return { status: "not_from_facebook" };
  const post = postFromEmail(mail);
  if (!post) return { status: "no_post_text" };
  return { status: "processed", summary: await ingestPosts(user, "facebook_email", [post]) };
}
