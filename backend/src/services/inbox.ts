import { and, desc, eq, isNotNull } from "drizzle-orm";
import { ImapFlow, type FetchMessageObject } from "imapflow";
import { simpleParser } from "mailparser";
import { allowPrivateNetwork } from "../config.js";
import { db } from "../db/index.js";
import { applications, mailAccounts, mailReplies, type MailAccount } from "../db/schema.js";
import { decryptJson } from "../lib/crypto.js";
import { resolvePublic } from "../lib/netGuard.js";
import { redis } from "../queues.js";
import { logEvent, STAGE_LABEL } from "./crm.js";
import type { SmtpCredentials } from "./mail.js";

export type ImapSettings = { host: string; port: number; secure: boolean };

/** What an SMTP mailbox stores once inbox checking is on. IMAP signs in with the same username and app password. */
export type MailboxCredentials = SmtpCredentials & { imap?: ImapSettings };

const DAY = 86_400_000;
/** The most messages one check looks at, oldest first. The next check carries on from there. */
const MAX_PER_CHECK = 1500;
/** Longest message body downloaded for a matched reply. */
const MAX_SOURCE_BYTES = 512 * 1024;
const MAX_TEXT = 20_000;

/** Free email providers: two people at gmail.com aren't the same company, so matching by domain skips these. */
const FREEMAIL = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "msn.com",
  "yahoo.com",
  "ymail.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "aol.com",
  "proton.me",
  "protonmail.com",
  "gmx.com",
  "gmx.de",
  "gmx.net",
  "web.de",
  "yandex.com",
  "yandex.ru",
  "mail.com",
  "mail.ru",
  "zoho.com",
  "qq.com",
  "163.com",
]);

const KNOWN_IMAP: Record<string, string> = {
  "smtp.gmail.com": "imap.gmail.com",
  "smtp.googlemail.com": "imap.gmail.com",
  "smtp.office365.com": "outlook.office365.com",
  "smtp-mail.outlook.com": "outlook.office365.com",
  "smtp.mail.yahoo.com": "imap.mail.yahoo.com",
  "smtp.mail.me.com": "imap.mail.me.com",
  "smtp.aol.com": "imap.aol.com",
};

/** A good first guess for the IMAP server of an SMTP host: smtp.example.com becomes imap.example.com on port 993. */
export function guessImap(smtpHost: string): ImapSettings {
  const host = smtpHost.trim().toLowerCase();
  return { host: KNOWN_IMAP[host] ?? host.replace(/^(smtp|mail|smtps?-?out)\./, "imap."), port: 993, secure: true };
}

/**
 * Connects to the user's IMAP server the same way mail.ts connects to SMTP: the host is resolved and checked now, the
 * connection goes to that exact address, TLS checks the certificate against the real name, and without implicit TLS
 * STARTTLS is required so the password never crosses the network in clear text.
 */
async function imapClient(settings: ImapSettings, creds: SmtpCredentials) {
  const [addr] = await resolvePublic(settings.host, "mail server");
  return new ImapFlow({
    host: allowPrivateNetwork ? settings.host : addr!.address,
    port: settings.port,
    secure: settings.secure,
    servername: settings.host,
    doSTARTTLS: settings.secure ? undefined : !allowPrivateNetwork,
    auth: { user: creds.username ?? "", pass: creds.password ?? "" },
    logger: false,
    disableAutoIdle: true,
    connectionTimeout: 20_000,
    greetingTimeout: 15_000,
    socketTimeout: 60_000,
  });
}

/** A user-facing reason for an IMAP failure. Raw errors can quote server responses or internal addresses. */
export function imapErrorMessage(err: unknown): string {
  const e = err as { authenticationFailed?: boolean; code?: string; message?: string; responseText?: string };
  if (e?.message && /isn't allowed|Couldn't find the mail server/.test(e.message)) return e.message;
  if (e?.authenticationFailed) {
    return "The inbox server rejected the username or app password. For Gmail, make sure IMAP is allowed and you used an app password.";
  }
  switch (e?.code) {
    case "ETIMEDOUT":
    case "ECONNREFUSED":
    case "ECONNRESET":
    case "ENOTFOUND":
    case "EHOSTUNREACH":
    case "NoConnection":
    case "ConnectionTimeout":
    case "GreetingTimeout":
      return "Couldn't connect to the inbox server. Check the IMAP server, port and security setting.";
  }
  if (e?.code?.startsWith("ERR_TLS") || e?.code?.startsWith("ERR_SSL") || /TLS|SSL|certificate/i.test(e?.message ?? "")) {
    return "The inbox server doesn't support a secure connection on this port.";
  }
  return "Couldn't read the inbox. Check the IMAP settings and try again.";
}

/** Signs in and opens the inbox read-only, to check the settings before they're saved. */
export async function verifyImap(settings: ImapSettings, creds: SmtpCredentials) {
  const client = await imapClient(settings, creds);
  await client.connect();
  try {
    const lock = await client.getMailboxLock("INBOX", { readOnly: true });
    lock.release();
  } finally {
    await client.logout().catch(() => client.close());
  }
}

// ------------------------------------------------------------------ matching

type Candidate = {
  id: string;
  userId: string;
  toEmail: string;
  messageId: string | null;
  sentAt: Date;
  stage: (typeof applications.$inferSelect)["stage"];
};

const normId = (id: string) => id.trim().replace(/^<|>$/g, "").toLowerCase();
const domainOf = (email: string) => email.split("@")[1]?.toLowerCase() ?? "";
const isDaemon = (from: string) => /^(mailer-daemon|postmaster|mail-daemon|bounce[s]?)@/i.test(from);

/** Message-IDs this message answers, from In-Reply-To and References. */
function referencedIds(msg: FetchMessageObject): string[] {
  const ids = new Set<string>();
  if (msg.envelope?.inReplyTo) for (const m of msg.envelope.inReplyTo.match(/<[^>]+>/g) ?? [msg.envelope.inReplyTo]) ids.add(normId(m));
  const headers = msg.headers?.toString("utf8") ?? "";
  const refs = /^references:((?:.*(?:\r?\n[ \t].*)*))/im.exec(headers)?.[1] ?? "";
  for (const m of refs.match(/<[^>]+>/g) ?? []) ids.add(normId(m));
  return [...ids];
}

function header(msg: FetchMessageObject, name: string): string | null {
  const re = new RegExp(`^${name}:\\s*(.*)$`, "im");
  return re.exec(msg.headers?.toString("utf8") ?? "")?.[1]?.trim() ?? null;
}

function kindOf(msg: FetchMessageObject, from: string): "reply" | "auto_reply" | "bounce" {
  if (isDaemon(from)) return "bounce";
  const auto = header(msg, "auto-submitted");
  if ((auto && auto.toLowerCase() !== "no") || header(msg, "x-autoreply") || header(msg, "x-autorespond")) return "auto_reply";
  if (/^(auto_reply|bulk|junk)$/i.test(header(msg, "precedence") ?? "")) return "auto_reply";
  if (/^(auto(matic)?[ -]?(reply|response)|out of (the )?office|abwesenheit|r[ée]ponse automatique)/i.test(msg.envelope?.subject ?? ""))
    return "auto_reply";
  return "reply";
}

/**
 * Finds the application a message answers: first by the Message-ID it replies to, then by the address the application
 * went to, then by that address's company domain when only one application went there. Returns null for everything else,
 * which is never stored.
 */
export function matchApplication(msg: { refs: string[]; from: string; date: Date }, candidates: Candidate[]): Candidate | null {
  if (msg.refs.length) {
    const byId = candidates.find((c) => c.messageId && msg.refs.includes(normId(c.messageId)));
    if (byId) return byId;
  }
  // A reply can't come before the application went out. Allow a few minutes for clock differences.
  const after = candidates.filter((c) => msg.date.getTime() >= c.sentAt.getTime() - 5 * 60_000);
  const byAddress = after.filter((c) => c.toEmail.toLowerCase() === msg.from).sort((a, b) => b.sentAt.getTime() - a.sentAt.getTime());
  if (byAddress[0]) return byAddress[0];
  const domain = domainOf(msg.from);
  if (!domain || FREEMAIL.has(domain)) return null;
  const byDomain = after.filter((c) => domainOf(c.toEmail) === domain);
  return byDomain.length === 1 ? byDomain[0]! : null;
}

/** The new part of a reply: drops quoted lines and everything from the "On ... wrote:" line of the quoted original. */
export function stripQuoted(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const joined = `${line} ${lines[i + 1] ?? ""}`;
    if (/^-{2,}\s*(original message|forwarded message)/i.test(line.trim())) break;
    if (/^(on\s.+wrote:|am\s.+schrieb.*:|le\s.+a écrit\s?:)\s*$/i.test(line.trim())) break;
    if (/^on\s.+/i.test(line.trim()) && /wrote:\s*$/i.test(joined.trim()) && !/wrote:/i.test(line)) break;
    if (/^from:\s.+/i.test(line.trim()) && /^(sent|date):\s/i.test((lines[i + 1] ?? "").trim())) break;
    if (line.startsWith(">")) continue;
    out.push(line);
  }
  const result = out.join("\n").trim();
  return result || text.trim();
}

// ------------------------------------------------------------------ checking

export type InboxCheckResult = { checked: number; found: number; error?: string };

export class InboxBusyError extends Error {}

/**
 * Reads new mail in the mailbox's INBOX (read-only, so nothing is marked as read) and saves the messages that answer one
 * of the user's applications. A reply from a person moves an application at "Applied" to "Replied".
 */
export async function checkInbox(accountId: string): Promise<InboxCheckResult> {
  const lockKey = `inbox-lock:${accountId}`;
  if (!(await redis.set(lockKey, "1", "EX", 300, "NX")))
    throw new InboxBusyError("This inbox is being checked right now. Try again in a minute.");
  try {
    const [account] = await db.select().from(mailAccounts).where(eq(mailAccounts.id, accountId));
    if (!account || account.provider !== "smtp" || !account.inboxEnabled) return { checked: 0, found: 0 };
    try {
      const result = await readInbox(account);
      await db
        .update(mailAccounts)
        .set({ inboxCheckedAt: new Date(), inboxError: null, inboxUidValidity: result.uidValidity, inboxLastUid: result.lastUid })
        .where(eq(mailAccounts.id, account.id));
      return { checked: result.checked, found: result.found };
    } catch (err) {
      const message = imapErrorMessage(err);
      await db.update(mailAccounts).set({ inboxCheckedAt: new Date(), inboxError: message }).where(eq(mailAccounts.id, account.id));
      return { checked: 0, found: 0, error: message };
    }
  } finally {
    await redis.del(lockKey);
  }
}

async function readInbox(account: MailAccount) {
  const creds = decryptJson<MailboxCredentials>(account.credentials);
  if (!creds.imap) throw Object.assign(new Error("Inbox settings are missing."), { code: "NoConnection" });

  const candidates: Candidate[] = (
    await db
      .select({
        id: applications.id,
        userId: applications.userId,
        toEmail: applications.toEmail,
        messageId: applications.messageId,
        sentAt: applications.sentAt,
        stage: applications.stage,
      })
      .from(applications)
      .where(
        and(
          eq(applications.userId, account.userId),
          eq(applications.method, "email"),
          eq(applications.status, "sent"),
          isNotNull(applications.sentAt),
        ),
      )
      .orderBy(desc(applications.sentAt))
  ).map((c) => ({ ...c, sentAt: c.sentAt! }));

  const client = await imapClient(creds.imap, creds);
  await client.connect();
  let checked = 0;
  let found = 0;
  try {
    const lock = await client.getMailboxLock("INBOX", { readOnly: true });
    try {
      const box = client.mailbox;
      if (!box) throw Object.assign(new Error("Couldn't open the inbox."), { code: "NoConnection" });
      const uidValidity = String(box.uidValidity);
      const top = Math.max(0, box.uidNext - 1);
      const resume = account.inboxUidValidity === uidValidity && account.inboxLastUid !== null;

      // Nothing has been sent yet, so nothing in the inbox can be a reply. Start from here next time.
      if (candidates.length === 0) return { uidValidity, lastUid: top, checked, found };

      let uids: number[];
      if (resume) {
        if (account.inboxLastUid! >= top) return { uidValidity, lastUid: account.inboxLastUid!, checked, found };
        uids = (await client.search({ uid: `${account.inboxLastUid! + 1}:*` }, { uid: true })) || [];
        uids = uids.filter((u) => u > account.inboxLastUid!);
      } else {
        // First check, or the server renumbered the mailbox: look back to the oldest application still in play.
        const oldest = candidates[candidates.length - 1]!.sentAt;
        const since = new Date(Math.max(oldest.getTime() - DAY, Date.now() - 180 * DAY));
        uids = (await client.search({ since }, { uid: true })) || [];
      }
      uids.sort((a, b) => a - b);
      const batch = uids.slice(0, MAX_PER_CHECK);
      const lastUid = batch.length < uids.length ? batch[batch.length - 1]! : Math.max(top, account.inboxLastUid ?? 0);
      if (batch.length === 0) return { uidValidity, lastUid, checked, found };

      // Headers only first. Bodies are downloaded later, and only for matches: the IMAP connection can't run another
      // command while a FETCH is still streaming.
      const own = account.email.toLowerCase();
      const matched: {
        uid: number;
        app: Candidate;
        kind: "reply" | "auto_reply" | "bounce";
        from: string;
        fromName: string | null;
        subject: string;
        date: Date;
        messageId: string;
      }[] = [];
      const daemons: { uid: number; date: Date; subject: string; messageId: string; from: string }[] = [];
      for await (const msg of client.fetch(
        batch.join(","),
        {
          uid: true,
          envelope: true,
          internalDate: true,
          headers: ["references", "auto-submitted", "x-autoreply", "x-autorespond", "precedence"],
        },
        { uid: true },
      )) {
        checked++;
        const sender = msg.envelope?.from?.[0];
        const from = sender?.address?.toLowerCase().trim() ?? "";
        if (!from || from === own) continue;
        const date = new Date((msg.envelope?.date ?? msg.internalDate ?? Date.now()) as string | Date);
        const messageId = msg.envelope?.messageId ? normId(msg.envelope.messageId) : `uid-${account.id}-${uidValidity}-${msg.uid}`;
        const subject = (msg.envelope?.subject ?? "").slice(0, 500);
        if (isDaemon(from)) {
          daemons.push({ uid: msg.uid, date, subject, messageId, from });
          continue;
        }
        const app = matchApplication({ refs: referencedIds(msg), from, date }, candidates);
        if (app)
          matched.push({
            uid: msg.uid,
            app,
            kind: kindOf(msg, from),
            from,
            fromName: sender?.name?.trim() || null,
            subject,
            date,
            messageId,
          });
      }

      for (const m of matched) {
        const text = await bodyText(client, m.uid);
        if (await saveReply(account, m.app, { ...m, text: stripQuoted(text) })) found++;
      }

      // Bounce notices rarely carry In-Reply-To, but their body quotes the original Message-ID or recipient.
      for (const d of daemons) {
        const raw = await bodyText(client, d.uid, true);
        const lower = raw.toLowerCase();
        const app =
          candidates.find((c) => c.messageId && lower.includes(normId(c.messageId))) ??
          candidates.find((c) => d.date >= c.sentAt && lower.includes(c.toEmail.toLowerCase()));
        if (!app) continue;
        const text = (await bodyText(client, d.uid)).slice(0, 4000);
        if (
          await saveReply(account, app, {
            kind: "bounce",
            from: d.from,
            fromName: "Mail delivery system",
            subject: d.subject,
            date: d.date,
            messageId: d.messageId,
            text,
          })
        )
          found++;
      }
      return { uidValidity, lastUid, checked, found };
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => client.close());
  }
}

/** Downloads one message (read-only, so it stays unread) and returns its plain text, or the raw source when asked. */
async function bodyText(client: ImapFlow, uid: number, raw = false): Promise<string> {
  const msg = await client.fetchOne(String(uid), { uid: true, source: { maxLength: MAX_SOURCE_BYTES } }, { uid: true });
  if (!msg || !msg.source) return "";
  if (raw) return msg.source.toString("utf8");
  const parsed = await simpleParser(msg.source, { skipImageLinks: true, skipTextToHtml: true });
  const text = parsed.text ?? (typeof parsed.html === "string" ? parsed.html.replace(/<[^>]+>/g, " ") : "");
  return text.slice(0, MAX_TEXT * 2);
}

async function saveReply(
  account: MailAccount,
  app: Candidate,
  m: {
    kind: "reply" | "auto_reply" | "bounce";
    from: string;
    fromName: string | null;
    subject: string;
    date: Date;
    messageId: string;
    text: string;
  },
): Promise<boolean> {
  const [row] = await db
    .insert(mailReplies)
    .values({
      userId: account.userId,
      applicationId: app.id,
      mailAccountId: account.id,
      messageId: m.messageId,
      kind: m.kind,
      fromEmail: m.from,
      fromName: m.fromName,
      subject: m.subject,
      text: m.text.slice(0, MAX_TEXT),
      receivedAt: m.date,
    })
    .onConflictDoNothing()
    .returning({ id: mailReplies.id });
  if (!row) return false;

  const who = m.fromName ? `${m.fromName} (${m.from})` : m.from;
  const body =
    m.kind === "bounce"
      ? `Delivery failed: the email to ${app.toEmail} bounced`
      : m.kind === "auto_reply"
        ? `Automatic reply from ${who}${m.subject ? `: ${m.subject}` : ""}`
        : `Reply from ${who}${m.subject ? `: ${m.subject}` : ""}`;
  await logEvent(account.userId, app.id, "reply", body, { replyId: row.id, kind: m.kind, from: m.from });

  // A real answer moves the application on. Later stages (interviewing, rejected...) are the user's call and stay.
  if (m.kind === "reply" && app.stage === "applied") {
    const [moved] = await db
      .update(applications)
      .set({ stage: "replied", stageChangedAt: new Date() })
      .where(and(eq(applications.id, app.id), eq(applications.stage, "applied")))
      .returning({ id: applications.id });
    if (moved) {
      app.stage = "replied";
      await logEvent(account.userId, app.id, "stage", `Moved from ${STAGE_LABEL.applied} to ${STAGE_LABEL.replied} when they replied`, {
        from: "applied",
        to: "replied",
        auto: true,
      });
    }
  }
  return true;
}
