import { eq } from "drizzle-orm";
import nodemailer from "nodemailer";
import { allowPrivateNetwork, config } from "../config.js";
import { db } from "../db/index.js";
import { mailAccounts, type MailAccount } from "../db/schema.js";
import { decryptJson, encryptJson } from "../lib/crypto.js";
import { fetchJson } from "../lib/http.js";
import { resolvePublic } from "../lib/netGuard.js";
import { refreshTokens, type OAuthTokens } from "./oauth.js";

export type SmtpCredentials = {
  host: string;
  port: number;
  secure: boolean;
  username?: string;
  password?: string;
};

export type OutgoingMail = {
  fromName: string;
  to: string;
  subject: string;
  text: string;
  replyTo?: string;
  attachments?: { filename: string; content: Buffer; contentType: string }[];
};

/** Thrown for failures that retrying won't fix, such as a revoked token. */
export class PermanentMailError extends Error {}

/**
 * Connects to a user's SMTP server. The host is resolved and checked right now and the connection goes to that exact
 * address, so changing DNS after the mailbox was saved can't point it at an internal service. TLS still checks the
 * certificate against the real host name. Without implicit TLS, STARTTLS is required so the password never goes in clear text.
 */
async function smtpTransport(c: SmtpCredentials) {
  const local = allowPrivateNetwork;
  const [addr] = await resolvePublic(c.host, "mail server");
  return nodemailer.createTransport({
    host: local ? c.host : addr!.address,
    port: c.port,
    secure: c.secure,
    requireTLS: !c.secure && !local,
    tls: { servername: c.host },
    auth: c.username ? { user: c.username, pass: c.password ?? "" } : undefined,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
  });
}

/**
 * Turns a mail-server failure into a message for the user. The raw error can quote the server's greeting or an internal
 * address and port, so only the kind of failure is passed on.
 */
export function smtpErrorMessage(err: unknown): string {
  const e = err as { code?: string; responseCode?: number; message?: string };
  if (e?.message && /isn't allowed|Couldn't find the mail server/.test(e.message)) return e.message;
  switch (e?.code) {
    case "EAUTH":
      return "The mail server rejected the username or password. Some providers need an app password.";
    case "ETIMEDOUT":
    case "ECONNECTION":
    case "ESOCKET":
    case "EDNS":
      return "Couldn't connect to the mail server. Check the host, port and security setting.";
    case "ETLS":
      return "The mail server doesn't support a secure connection on this port.";
    case "EENVELOPE":
      return "The mail server refused the sender or recipient address.";
    case "EMESSAGE":
      return "The mail server refused the message.";
  }
  if (typeof e?.responseCode === "number") return `The mail server refused the email (code ${e.responseCode}).`;
  return "The mail server couldn't send the email.";
}

export async function verifySmtp(c: SmtpCredentials) {
  await (await smtpTransport(c)).verify();
}

/** Demo mailboxes deliver to the local mail catcher (Mailpit) so nothing leaves the machine. */
export const demoSmtp = (): SmtpCredentials => ({ host: config.DEV_SMTP_HOST, port: config.DEV_SMTP_PORT, secure: false });

async function freshAccessToken(account: MailAccount): Promise<string> {
  const provider = account.provider === "gmail" ? "google" : "microsoft";
  const creds = decryptJson<OAuthTokens>(account.credentials);
  if (creds.expiresAt && creds.expiresAt > Date.now() + 60_000) return creds.accessToken;
  if (!creds.refreshToken) throw new PermanentMailError("Mailbox access expired. Please reconnect this mailbox.");
  try {
    const next = await refreshTokens(provider, creds.refreshToken);
    await db
      .update(mailAccounts)
      .set({ credentials: encryptJson(next), lastError: null })
      .where(eq(mailAccounts.id, account.id));
    return next.accessToken;
  } catch (err) {
    if (/HTTP 400|HTTP 401|invalid_grant/i.test(String(err))) {
      throw new PermanentMailError("Mailbox access was revoked. Please reconnect this mailbox.");
    }
    throw err;
  }
}

async function buildMime(account: MailAccount, mail: OutgoingMail): Promise<Buffer> {
  const composer = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: "unix" });
  const info = await composer.sendMail({
    from: { name: mail.fromName, address: account.email },
    to: mail.to,
    replyTo: mail.replyTo,
    subject: mail.subject,
    text: mail.text,
    attachments: mail.attachments,
  });
  return info.message as Buffer;
}

/** Sends from the user's own mailbox. Returns the provider's message id when it gives one. */
export async function sendMail(account: MailAccount, mail: OutgoingMail): Promise<string | null> {
  if (account.provider === "smtp") {
    const creds = decryptJson<SmtpCredentials>(account.credentials);
    const info = await (
      await smtpTransport(creds)
    ).sendMail({
      from: { name: mail.fromName, address: account.email },
      to: mail.to,
      replyTo: mail.replyTo,
      subject: mail.subject,
      text: mail.text,
      attachments: mail.attachments,
    });
    return info.messageId ?? null;
  }

  const token = await freshAccessToken(account);

  if (account.provider === "gmail") {
    const raw = (await buildMime(account, mail)).toString("base64url");
    const res = await fetchJson<{ id: string }>(
      "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
      {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ raw }),
      },
      30_000,
    );
    return res.id;
  }

  // Outlook via Microsoft Graph. Graph returns 202 with no message id.
  const res = await fetch("https://graph.microsoft.com/v1.0/me/sendMail", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    signal: AbortSignal.timeout(30_000),
    body: JSON.stringify({
      message: {
        subject: mail.subject,
        body: { contentType: "Text", content: mail.text },
        toRecipients: [{ emailAddress: { address: mail.to } }],
        replyTo: mail.replyTo ? [{ emailAddress: { address: mail.replyTo } }] : [],
        attachments: (mail.attachments ?? []).map((a) => ({
          "@odata.type": "#microsoft.graph.fileAttachment",
          name: a.filename,
          contentType: a.contentType,
          contentBytes: a.content.toString("base64"),
        })),
      },
      saveToSentItems: true,
    }),
  });
  if (!res.ok) {
    const body = await res.text();
    if (res.status === 401 || res.status === 403) throw new PermanentMailError(`Outlook refused the message: ${body.slice(0, 200)}`);
    throw new Error(`Outlook send failed (${res.status}): ${body.slice(0, 200)}`);
  }
  return null;
}
