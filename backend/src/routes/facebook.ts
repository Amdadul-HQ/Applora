import { createHash, timingSafeEqual } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { config, devMode, features } from "../config.js";
import { db } from "../db/index.js";
import { facebookPages } from "../db/schema.js";
import { requireAuth } from "../lib/auth.js";
import { badRequest, conflict, forbidden, notFound, planLimit } from "../lib/errors.js";
import { parse } from "../lib/validate.js";
import { withUserLock } from "../services/usage.js";
import { enqueueFacebookPage } from "../queues.js";
import {
  APPROVAL_MESSAGE,
  FacebookApprovalError,
  fetchPage,
  handleInboundEmail,
  inboundAddress,
  PAGE_LIMIT,
  parsePageInput,
  resolvePage,
  type InboundEmail,
} from "../services/facebook.js";
import { ingestPosts, recentPosts, textId } from "../services/postFilter.js";

/** In development the webhook works without setup, so the flow can be tried locally. */
const webhookSecret = () => config.INBOUND_WEBHOOK_SECRET ?? (devMode ? "dev-inbound-secret" : null);

/** Compares hashes, so inputs of any length or alphabet compare in constant time without throwing. */
const safeEqual = (a: string, b: string) =>
  timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());

/** Accepts Postmark's inbound JSON, Mailgun-style fields, or a plain { to, from, subject, text, html } body. */
function toInbound(body: Record<string, unknown>): InboundEmail {
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const headers = Array.isArray(body.Headers) ? (body.Headers as { Name: string; Value: string }[]) : [];
  const header = (n: string) => headers.find((h) => h.Name.toLowerCase() === n)?.Value ?? "";
  const to = [
    str(body.OriginalRecipient),
    str(body.To),
    str(body.Cc),
    str(body.Bcc),
    header("x-original-to"),
    header("delivered-to"),
    str(body.recipient),
    str(body.to),
  ]
    .flatMap((s) => s.split(","))
    .map((s) => s.trim())
    .filter(Boolean);
  const dateRaw = str(body.Date) || str(body.date);
  return {
    to,
    from: str(body.From) || str(body.from) || str(body.sender),
    subject: str(body.Subject) || str(body.subject),
    // A group notification is a few KB. The caps keep one huge email from tying up the parser.
    text: (str(body.TextBody) || str(body.text) || str(body["body-plain"])).slice(0, 30_000),
    html: (str(body.HtmlBody) || str(body.html) || str(body["body-html"])).slice(0, 200_000),
    date: dateRaw && !Number.isNaN(Date.parse(dateRaw)) ? new Date(dateRaw) : null,
    messageId: str(body.MessageID) || str(body.messageId) || null,
  };
}

export const facebookRoutes: FastifyPluginAsync = async (app) => {
  /** Called by the inbound mail service. Always answers 200 for real mail so the service doesn't retry. */
  app.post("/api/inbound/email", { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req, reply) => {
    const secret = webhookSecret();
    if (!secret) return reply.status(503).send({ error: { code: "not_configured", message: "INBOUND_WEBHOOK_SECRET is not set." } });
    const given = String(req.headers["x-inbound-secret"] ?? (req.query as Record<string, string>).secret ?? "");
    if (!safeEqual(given, secret)) throw forbidden("Wrong inbound secret.");
    const result = await handleInboundEmail(toInbound((req.body ?? {}) as Record<string, unknown>));
    return { ok: true, ...result };
  });

  await app.register(async (secured) => {
    requireAuth(secured);

    secured.get("/api/facebook", async (req) => {
      const pages = await db
        .select()
        .from(facebookPages)
        .where(eq(facebookPages.userId, req.user!.id))
        .orderBy(desc(facebookPages.createdAt));
      return {
        pages: {
          available: features.facebookPages,
          limit: PAGE_LIMIT[req.user!.plan],
          items: pages.map((p) => ({
            id: p.id,
            name: p.name,
            url: p.url,
            active: p.active,
            lastFetchedAt: p.lastFetchedAt,
            lastPostAt: p.lastPostAt,
            lastError: p.lastError,
            waitingForApproval: p.lastError === APPROVAL_MESSAGE,
          })),
        },
        email: {
          // The forwarding address lets mail add jobs to this account, so it appears only once the email is confirmed.
          address: req.user!.emailVerifiedAt ? await inboundAddress(req.user!) : null,
          needsVerification: !req.user!.emailVerifiedAt,
          live: features.inboundEmail,
          canSendTest: devMode,
        },
        recent: await recentPosts(req.user!.id, 20),
      };
    });

    secured.post("/api/facebook/pages", { config: { rateLimit: { max: 20, timeWindow: "10 minutes" } } }, async (req, reply) => {
      if (!features.facebookPages) throw badRequest("Facebook Pages aren't set up on this server yet.");
      const body = parse(z.object({ url: z.string().trim().min(2).max(300) }), req.body);
      const { ref, url } = parsePageInput(body.url);
      const atLimit = async () => {
        const existing = await db.select({ id: facebookPages.id }).from(facebookPages).where(eq(facebookPages.userId, req.user!.id));
        if (existing.length >= PAGE_LIMIT[req.user!.plan]) {
          throw planLimit(
            `You can follow ${PAGE_LIMIT[req.user!.plan]} Pages on your plan.${req.user!.plan === "free" ? " Upgrade to Pro to follow more." : ""}`,
          );
        }
      };
      await atLimit();
      // Look the Page up now when Meta allows it. If the app isn't approved yet, save it and try again later.
      let pageRef = ref;
      let name = ref;
      let lastError: string | null = null;
      try {
        const page = await resolvePage(ref);
        pageRef = page.id;
        name = page.name;
      } catch (err) {
        if (err instanceof FacebookApprovalError) lastError = APPROVAL_MESSAGE;
        else throw err;
      }
      const created = await withUserLock(req.user!.id, "facebook-pages", async () => {
        await atLimit();
        const [dupe] = await db
          .select({ id: facebookPages.id })
          .from(facebookPages)
          .where(and(eq(facebookPages.userId, req.user!.id), eq(facebookPages.pageRef, pageRef)));
        if (dupe) throw conflict("You already follow that Page.");
        const [row] = await db.insert(facebookPages).values({ userId: req.user!.id, pageRef, name, url, lastError }).returning();
        return row;
      });
      if (!lastError) await enqueueFacebookPage(created!.id);
      return reply.status(201).send({ page: created });
    });

    secured.delete<{ Params: { id: string } }>("/api/facebook/pages/:id", async (req) => {
      const [row] = await db
        .delete(facebookPages)
        .where(and(eq(facebookPages.id, req.params.id), eq(facebookPages.userId, req.user!.id)))
        .returning();
      if (!row) throw notFound("Page");
      return { ok: true };
    });

    secured.post<{ Params: { id: string } }>(
      "/api/facebook/pages/:id/fetch",
      { config: { rateLimit: { max: 20, timeWindow: "10 minutes" } } },
      async (req) => {
        const [row] = await db
          .select()
          .from(facebookPages)
          .where(and(eq(facebookPages.id, req.params.id), eq(facebookPages.userId, req.user!.id)));
        if (!row) throw notFound("Page");
        return fetchPage(row);
      },
    );

    /** Development only: runs a pasted group post through the same checker as a forwarded email. */
    secured.post("/api/facebook/email/test", async (req) => {
      if (!devMode) throw forbidden("Only available in local development.");
      const body = parse(
        z.object({ text: z.string().trim().min(20).max(10000), groupName: z.string().trim().max(120).optional() }),
        req.body,
      );
      return ingestPosts(req.user!, "facebook_email", [
        {
          externalId: textId(body.text, null),
          text: body.text,
          url: null,
          postedAt: new Date(),
          sourceName: body.groupName || "Test group",
        },
      ]);
    });
  });
};
