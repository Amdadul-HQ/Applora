import { and, asc, eq } from "drizzle-orm";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { devMode } from "../config.js";
import { db } from "../db/index.js";
import { mailAccounts, socialConnections, type MailAccount } from "../db/schema.js";
import { appUrl, requireAuth, requireVerified } from "../lib/auth.js";
import { decryptJson, encryptJson } from "../lib/crypto.js";
import { badRequest, forbidden, notFound, tooMany } from "../lib/errors.js";
import { assertPublicHost } from "../lib/netGuard.js";
import { parse } from "../lib/validate.js";
import { enqueueInboxCheck } from "../queues.js";
import { checkInbox, guessImap, imapErrorMessage, InboxBusyError, verifyImap, type MailboxCredentials } from "../services/inbox.js";
import { demoSmtp, sendMail, smtpErrorMessage, verifySmtp } from "../services/mail.js";
import {
  consumeState,
  exchangeCode,
  isOAuthProvider,
  OAUTH,
  oauthConfigured,
  startOAuth,
  type OAuthProviderId,
} from "../services/oauth.js";

/** Inbox settings to show the user: the server, never the password. */
function inboxInfo(m: MailAccount) {
  if (m.provider !== "smtp") return null;
  let creds: MailboxCredentials;
  try {
    creds = decryptJson<MailboxCredentials>(m.credentials);
  } catch {
    return null;
  }
  const settings = creds.imap ?? guessImap(creds.host);
  return {
    enabled: m.inboxEnabled,
    host: settings.host,
    port: settings.port,
    secure: settings.secure,
    checkedAt: m.inboxCheckedAt,
    error: m.inboxError,
  };
}

const safeMailbox = (m: MailAccount) => ({
  id: m.id,
  provider: m.provider,
  email: m.email,
  displayName: m.displayName,
  isDefault: m.isDefault,
  lastError: m.lastError,
  createdAt: m.createdAt,
  inbox: inboxInfo(m),
});

const ImapBody = z.object({
  host: z.string().trim().min(3).max(200),
  port: z.number().int().min(1).max(65535),
  secure: z.boolean(),
});

/** Signs in to the inbox before saving, so a typo shows up now rather than as a silent failure later. */
async function checkImap(settings: z.infer<typeof ImapBody>, creds: MailboxCredentials) {
  await assertPublicHost(settings.host);
  try {
    await verifyImap(settings, creds);
  } catch (err) {
    throw badRequest(`Couldn't open the inbox to look for replies: ${imapErrorMessage(err)}`);
  }
}

async function addMailbox(userId: string, values: Omit<typeof mailAccounts.$inferInsert, "userId" | "isDefault">) {
  const [existing] = await db
    .select()
    .from(mailAccounts)
    .where(and(eq(mailAccounts.userId, userId), eq(mailAccounts.email, values.email), eq(mailAccounts.provider, values.provider)));
  if (existing) {
    const [updated] = await db
      .update(mailAccounts)
      .set({
        credentials: values.credentials,
        displayName: values.displayName,
        lastError: null,
        ...(values.inboxEnabled === undefined
          ? {}
          : { inboxEnabled: values.inboxEnabled, inboxUidValidity: null, inboxLastUid: null, inboxError: null }),
      })
      .where(eq(mailAccounts.id, existing.id))
      .returning();
    return updated!;
  }
  const [any] = await db.select({ id: mailAccounts.id }).from(mailAccounts).where(eq(mailAccounts.userId, userId)).limit(1);
  const [created] = await db
    .insert(mailAccounts)
    .values({ ...values, userId, isDefault: !any })
    .returning();
  return created!;
}

export const connectionRoutes: FastifyPluginAsync = async (app) => {
  // OAuth callbacks arrive from the provider; the session cookie still identifies the user.
  app.get<{ Params: { provider: string }; Querystring: { code?: string; state?: string; error?: string } }>(
    "/api/oauth/:provider/callback",
    async (req, reply) => {
      const { provider } = req.params;
      const back = (q: string) => reply.redirect(appUrl(`/connections?${q}`));
      if (!isOAuthProvider(provider)) return back("error=unknown_provider");
      if (req.query.error) return back(`error=${encodeURIComponent(req.query.error)}`);
      if (!req.query.code || !req.query.state) return back("error=missing_code");
      try {
        const state = await consumeState(provider, req.query.state);
        if (!req.user || req.user.id !== state.userId) return back("error=session_mismatch");
        const tokens = await exchangeCode(provider, req.query.code, state.verifier);
        const profile = await OAUTH[provider].profile(tokens.accessToken);
        if (provider === "google" || provider === "microsoft") {
          if (!profile.email) return back("error=no_email");
          await addMailbox(state.userId, {
            provider: provider === "google" ? "gmail" : "outlook",
            email: profile.email.toLowerCase(),
            displayName: profile.name,
            credentials: encryptJson(tokens),
          });
        } else {
          await db
            .insert(socialConnections)
            .values({
              userId: state.userId,
              provider,
              externalId: profile.id,
              handle: profile.handle,
              profile: profile.raw,
              credentials: encryptJson(tokens),
            })
            .onConflictDoUpdate({
              target: [socialConnections.userId, socialConnections.provider],
              set: { externalId: profile.id, handle: profile.handle, profile: profile.raw, credentials: encryptJson(tokens) },
            });
        }
        return back(`connected=${provider}`);
      } catch (err) {
        req.log.warn({ err }, "OAuth callback failed");
        return back("error=connection_failed");
      }
    },
  );

  // Opened by a full-page navigation, so a signed-out user is sent to the login page rather than shown JSON.
  app.get<{ Params: { provider: string } }>("/api/oauth/:provider/start", async (req, reply) => {
    if (!req.user) return reply.redirect(appUrl("/login?next=/connections"));
    if (!isOAuthProvider(req.params.provider)) throw notFound("Provider");
    if ((req.params.provider === "google" || req.params.provider === "microsoft") && !req.user.emailVerifiedAt) {
      return reply.redirect(appUrl(`/connections?error=${encodeURIComponent("Confirm your email address before connecting a mailbox.")}`));
    }
    try {
      return reply.redirect(await startOAuth(req.params.provider, req.user.id));
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not start the connection.";
      return reply.redirect(appUrl(`/connections?error=${encodeURIComponent(message)}`));
    }
  });

  await app.register(async (secured) => {
    requireAuth(secured);

    secured.get("/api/connections", async (req) => {
      const userId = req.user!.id;
      const [mail, social] = await Promise.all([
        db.select().from(mailAccounts).where(eq(mailAccounts.userId, userId)).orderBy(asc(mailAccounts.createdAt)),
        db.select().from(socialConnections).where(eq(socialConnections.userId, userId)),
      ]);
      return {
        mailAccounts: mail.map(safeMailbox),
        social: social.map((s) => ({ id: s.id, provider: s.provider, handle: s.handle, createdAt: s.createdAt })),
        providers: Object.fromEntries(
          (Object.keys(OAUTH) as OAuthProviderId[]).map((p) => [p, { label: OAUTH[p].label, configured: oauthConfigured(p) }]),
        ),
        demoMailboxAvailable: devMode,
      };
    });

    secured.delete<{ Params: { provider: string } }>("/api/social/:provider", async (req) => {
      const provider = z.enum(["linkedin", "x"]).parse(req.params.provider);
      await db.delete(socialConnections).where(and(eq(socialConnections.userId, req.user!.id), eq(socialConnections.provider, provider)));
      return { ok: true };
    });

    secured.post("/api/mail-accounts/smtp", { config: { rateLimit: { max: 10, timeWindow: "10 minutes" } } }, async (req, reply) => {
      requireVerified(req.user!);
      const body = parse(
        z.object({
          email: z.string().trim().toLowerCase().email(),
          displayName: z.string().trim().max(120).nullable().optional(),
          host: z.string().trim().min(3).max(200),
          port: z.number().int().min(1).max(65535),
          secure: z.boolean(),
          username: z.string().trim().min(1).max(200),
          password: z.string().min(1).max(500),
          /** IMAP server to check for replies with the same username and password. Null or missing: sending only. */
          inbox: ImapBody.nullable().optional(),
        }),
        req.body,
      );
      await assertPublicHost(body.host);
      const creds: MailboxCredentials = {
        host: body.host,
        port: body.port,
        secure: body.secure,
        username: body.username,
        password: body.password,
      };
      try {
        await verifySmtp(creds);
      } catch (err) {
        throw badRequest(smtpErrorMessage(err));
      }
      if (body.inbox) {
        await checkImap(body.inbox, creds);
        creds.imap = body.inbox;
      }
      const account = await addMailbox(req.user!.id, {
        provider: "smtp",
        email: body.email,
        displayName: body.displayName ?? null,
        credentials: encryptJson(creds),
        inboxEnabled: Boolean(body.inbox),
        // New or changed settings start a fresh look back over recent mail.
        inboxUidValidity: null,
        inboxLastUid: null,
        inboxError: null,
      });
      if (account.inboxEnabled) await enqueueInboxCheck(account.id);
      return reply.status(201).send({ mailAccount: safeMailbox(account) });
    });

    /** Local development only: a mailbox that delivers to Mailpit. */
    secured.post("/api/mail-accounts/demo", async (req, reply) => {
      if (!devMode) throw forbidden("Demo mailboxes are only available in local development.");
      requireVerified(req.user!);
      const account = await addMailbox(req.user!.id, {
        provider: "smtp",
        email: req.user!.email,
        displayName: "Demo mailbox (Mailpit)",
        credentials: encryptJson(demoSmtp()),
      });
      return reply.status(201).send({ mailAccount: safeMailbox(account) });
    });

    secured.patch<{ Params: { id: string } }>("/api/mail-accounts/:id", async (req) => {
      const body = parse(z.object({ isDefault: z.literal(true) }), req.body);
      const [m] = await db
        .select()
        .from(mailAccounts)
        .where(and(eq(mailAccounts.id, req.params.id), eq(mailAccounts.userId, req.user!.id)));
      if (!m) throw notFound("Mailbox");
      if (body.isDefault) {
        await db.update(mailAccounts).set({ isDefault: false }).where(eq(mailAccounts.userId, req.user!.id));
        await db.update(mailAccounts).set({ isDefault: true }).where(eq(mailAccounts.id, m.id));
      }
      return { ok: true };
    });

    secured.delete<{ Params: { id: string } }>("/api/mail-accounts/:id", async (req) => {
      const [m] = await db
        .delete(mailAccounts)
        .where(and(eq(mailAccounts.id, req.params.id), eq(mailAccounts.userId, req.user!.id)))
        .returning();
      if (!m) throw notFound("Mailbox");
      if (m.isDefault) {
        const [next] = await db.select().from(mailAccounts).where(eq(mailAccounts.userId, req.user!.id)).limit(1);
        if (next) await db.update(mailAccounts).set({ isDefault: true }).where(eq(mailAccounts.id, next.id));
      }
      return { ok: true };
    });

    /** Turns reply checking on (after signing in to the inbox) or off for an SMTP mailbox. */
    secured.put<{ Params: { id: string } }>(
      "/api/mail-accounts/:id/inbox",
      { config: { rateLimit: { max: 10, timeWindow: "10 minutes" } } },
      async (req) => {
        requireVerified(req.user!);
        const body = parse(
          z.discriminatedUnion("enabled", [
            z.object({ enabled: z.literal(false) }),
            ImapBody.extend({
              enabled: z.literal(true),
              /** Only when the inbox needs a different app password from sending. */
              password: z.string().min(1).max(500).optional(),
            }),
          ]),
          req.body,
        );
        const [m] = await db
          .select()
          .from(mailAccounts)
          .where(and(eq(mailAccounts.id, req.params.id), eq(mailAccounts.userId, req.user!.id)));
        if (!m) throw notFound("Mailbox");
        if (m.provider !== "smtp") throw badRequest("Reply checking works with SMTP mailboxes, which have an app password.");
        if (m.displayName?.startsWith("Demo mailbox")) throw badRequest("The demo mailbox has no inbox to check.");
        if (!body.enabled) {
          const [updated] = await db
            .update(mailAccounts)
            .set({ inboxEnabled: false, inboxError: null })
            .where(eq(mailAccounts.id, m.id))
            .returning();
          return { mailAccount: safeMailbox(updated!) };
        }
        const creds = decryptJson<MailboxCredentials>(m.credentials);
        if (body.password) creds.password = body.password;
        const settings = { host: body.host, port: body.port, secure: body.secure };
        await checkImap(settings, creds);
        const same = creds.imap && creds.imap.host === settings.host && creds.imap.port === settings.port;
        creds.imap = settings;
        const [updated] = await db
          .update(mailAccounts)
          .set({
            credentials: encryptJson(creds),
            inboxEnabled: true,
            inboxError: null,
            ...(same ? {} : { inboxUidValidity: null, inboxLastUid: null }),
          })
          .where(eq(mailAccounts.id, m.id))
          .returning();
        await enqueueInboxCheck(m.id);
        return { mailAccount: safeMailbox(updated!) };
      },
    );

    /** Checks the inbox for replies right now, instead of waiting for the next 15-minute round. */
    secured.post<{ Params: { id: string } }>(
      "/api/mail-accounts/:id/inbox/check",
      { config: { rateLimit: { max: 6, timeWindow: "10 minutes" } } },
      async (req) => {
        const [m] = await db
          .select()
          .from(mailAccounts)
          .where(and(eq(mailAccounts.id, req.params.id), eq(mailAccounts.userId, req.user!.id)));
        if (!m) throw notFound("Mailbox");
        if (!m.inboxEnabled) throw badRequest("Turn on reply checking for this mailbox first.");
        try {
          const result = await checkInbox(m.id);
          if (result.error) throw badRequest(result.error);
          return result;
        } catch (err) {
          if (err instanceof InboxBusyError) throw tooMany(err.message);
          throw err;
        }
      },
    );

    secured.post<{ Params: { id: string } }>(
      "/api/mail-accounts/:id/test",
      { config: { rateLimit: { max: 5, timeWindow: "10 minutes" } } },
      async (req) => {
        const [m] = await db
          .select()
          .from(mailAccounts)
          .where(and(eq(mailAccounts.id, req.params.id), eq(mailAccounts.userId, req.user!.id)));
        if (!m) throw notFound("Mailbox");
        try {
          await sendMail(m, {
            fromName: req.user!.name,
            to: m.email,
            subject: "Applora test email",
            text: "This test message confirms Applora can send applications from this mailbox.",
          });
          await db.update(mailAccounts).set({ lastError: null }).where(eq(mailAccounts.id, m.id));
          return { ok: true, sentTo: m.email };
        } catch (err) {
          const message = m.provider === "smtp" ? smtpErrorMessage(err) : err instanceof Error ? err.message : String(err);
          await db
            .update(mailAccounts)
            .set({ lastError: message.slice(0, 500) })
            .where(eq(mailAccounts.id, m.id));
          throw badRequest(`Test email failed: ${message}`);
        }
      },
    );
  });
};
