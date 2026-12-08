import bcrypt from "bcryptjs";
import { and, eq, gt } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { config, secureCookies } from "../config.js";
import { db } from "../db/index.js";
import { sessions, users, type User } from "../db/schema.js";
import { MAILPIT_HINT, systemMailCaught } from "../services/systemMail.js";
import { randomToken, sha256 } from "./crypto.js";
import { forbidden, notFound, unauthorized, unverified } from "./errors.js";

export const SESSION_COOKIE = "ap_session";
const SESSION_DAYS = 30;
const DAY = 86_400_000;

declare module "fastify" {
  interface FastifyRequest {
    user: User | null;
  }
}

export const hashPassword = (password: string) => bcrypt.hash(password, 12);
export const verifyPassword = (password: string, hash: string) => bcrypt.compare(password, hash);
/** Real hash of a random value, compared against when an email has no account so timing stays the same. */
export const DUMMY_HASH = bcrypt.hashSync(randomToken(), 12);

export async function createSession(req: FastifyRequest, reply: FastifyReply, userId: string) {
  const token = randomToken();
  const expiresAt = new Date(Date.now() + SESSION_DAYS * DAY);
  await db.insert(sessions).values({
    id: sha256(token),
    userId,
    expiresAt,
    userAgent: req.headers["user-agent"]?.slice(0, 300) ?? null,
    ip: req.ip,
  });
  setSessionCookie(reply, token, expiresAt);
}

function setSessionCookie(reply: FastifyReply, token: string, expiresAt: Date) {
  reply.setCookie(SESSION_COOKIE, token, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: secureCookies,
    expires: expiresAt,
  });
}

export async function destroySession(req: FastifyRequest, reply: FastifyReply) {
  const token = req.cookies[SESSION_COOKIE];
  if (token) await db.delete(sessions).where(eq(sessions.id, sha256(token)));
  reply.clearCookie(SESSION_COOKIE, { path: "/" });
}

/** Methods that change state must carry this header. Browsers can't add it cross-site without a CORS preflight. */
export const CSRF_HEADER = "x-requested-with";
// Gateways post here from their own servers or the customer's browser. Each result is checked with the gateway itself.
const CSRF_EXEMPT = new Set([
  "/api/billing/webhook",
  "/api/inbound/email",
  "/api/billing/sslcommerz/success",
  "/api/billing/sslcommerz/fail",
  "/api/billing/sslcommerz/cancel",
  "/api/billing/sslcommerz/ipn",
]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function registerAuth(app: FastifyInstance) {
  app.decorateRequest("user", null);

  // An id that isn't a UUID can't exist, so answer 404 instead of letting Postgres reject it.
  app.addHook("preValidation", async (req) => {
    const id = (req.params as Record<string, string> | undefined)?.id;
    if (id !== undefined && !UUID_RE.test(id)) throw notFound();
  });

  app.addHook("onRequest", async (req) => {
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method) && !CSRF_EXEMPT.has(req.url.split("?")[0]!)) {
      if (req.headers[CSRF_HEADER] !== "Applora") throw forbidden("Missing request header.");
    }
    const token = req.cookies[SESSION_COOKIE];
    if (!token) return;
    const id = sha256(token);
    const [row] = await db
      .select({ user: users, expiresAt: sessions.expiresAt })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(and(eq(sessions.id, id), gt(sessions.expiresAt, new Date())))
      .limit(1);
    if (!row) return;
    req.user = row.user;
    // Sliding expiry: extend sessions that are used in their last week.
    if (row.expiresAt.getTime() - Date.now() < 7 * DAY) {
      const expiresAt = new Date(Date.now() + SESSION_DAYS * DAY);
      await db.update(sessions).set({ expiresAt }).where(eq(sessions.id, id));
    }
  });
}

/** Adds a login check to every route in the plugin it is called in. */
/** Admins are flagged in the database, or listed in ADMIN_EMAILS (handy for the very first admin). */
export const isAdmin = (u: Pick<User, "email" | "isAdmin">) => u.isAdmin || config.ADMIN_EMAILS.includes(u.email.toLowerCase());

/** Every route in the plugin needs a signed-in admin. Others get 404, so the admin area isn't advertised. */
export function requireAdmin(app: FastifyInstance) {
  app.addHook("preHandler", async (req) => {
    if (!req.user) throw unauthorized();
    if (!isAdmin(req.user)) throw notFound();
  });
}

export function requireAuth(app: FastifyInstance) {
  app.addHook("preHandler", async (req) => {
    if (!req.user) throw unauthorized();
  });
}

export const publicUser = (u: User) => ({
  id: u.id,
  email: u.email,
  name: u.name,
  plan: u.plan,
  planRenewsAt: u.planRenewsAt,
  emailVerified: Boolean(u.emailVerifiedAt),
  emailReminders: u.emailReminders,
  isAdmin: isAdmin(u),
  createdAt: u.createdAt,
});

/**
 * Connecting a mailbox, saving an API key or getting a forwarding address needs a confirmed email. Otherwise someone could sign
 * up with another person's address, connect their own mail server, and still control it after that person reset the password.
 */
export function requireVerified(user: { email: string; emailVerifiedAt: Date | null }) {
  if (!user.emailVerifiedAt) throw unverified(user.email, systemMailCaught ? MAILPIT_HINT : undefined);
}

export const appUrl = (path = "") => `${config.APP_URL.replace(/\/$/, "")}${path}`;
