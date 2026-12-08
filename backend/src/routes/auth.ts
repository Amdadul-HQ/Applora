import { and, eq, gt, isNull } from "drizzle-orm";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { db } from "../db/index.js";
import { emailVerifications, passwordResets, resumes, sessions, users } from "../db/schema.js";
import { appUrl, createSession, destroySession, DUMMY_HASH, hashPassword, publicUser, requireAuth, verifyPassword } from "../lib/auth.js";
import { randomToken, sha256 } from "../lib/crypto.js";
import { badRequest, conflict, tooMany, unauthorized } from "../lib/errors.js";
import { limitsFor } from "../lib/plans.js";
import { storage } from "../lib/storage.js";
import { parse } from "../lib/validate.js";
import { redis } from "../queues.js";
import { sendSystemMail, systemMailCaught } from "../services/systemMail.js";
import { usageFor } from "../services/usage.js";
import { publicAccess, resolveAccess } from "../services/userKeys.js";

const Email = z.string().trim().toLowerCase().email().max(254);

/** Passwords people pick first, which guessing tools try first. */
const COMMON = new Set(
  "12345678 123456789 1234567890 password password1 password123 qwertyuiop qwerty123 11111111 00000000 iloveyou abcd1234 12341234 87654321 letmein1 welcome1 admin123 football baseball sunshine princess".split(
    " ",
  ),
);
const Password = z
  .string()
  .min(8, "Use at least 8 characters.")
  .max(200)
  .refine((v) => !COMMON.has(v.toLowerCase()), "That password is too common. Pick something harder to guess.")
  .refine((v) => new Set(v).size >= 4, "Use a mix of different characters.");

/** A display name on one line: it goes into email greetings, so line breaks and control characters aren't allowed. */
export const Name = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u, "Use letters, numbers and spaces only.");

const authLimit = { config: { rateLimit: { max: 10, timeWindow: "15 minutes" } } };

/** After this many wrong passwords in LOCK_MINUTES an account stops accepting logins for LOCK_MINUTES, whatever address they come from. */
const MAX_FAILED_LOGINS = 10;
const LOCK_MINUTES = 15;
const failKey = (email: string) => `login-fail:${email}`;

const VERIFY_HOURS = 48;

/** Sends a confirmation link. The link only works for a signed-in session of the same account (see /api/auth/verify-email). */
export async function sendVerificationEmail(user: { id: string; email: string; name: string }) {
  const token = randomToken();
  await db.insert(emailVerifications).values({
    id: sha256(token),
    userId: user.id,
    email: user.email,
    expiresAt: new Date(Date.now() + VERIFY_HOURS * 3_600_000),
  });
  const link = appUrl(`/verify-email?token=${token}`);
  await sendSystemMail(
    user.email,
    "Confirm your email for Applora",
    `Hi ${oneLine(user.name)},\n\nConfirm this is your email address so you can connect a mailbox and send applications:\n\n${link}\n\nThe link works for ${VERIFY_HOURS} hours. If you didn't create an Applora account, you can ignore this email.`,
  );
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 120);

export const authRoutes: FastifyPluginAsync = async (app) => {
  app.post("/api/auth/register", authLimit, async (req, reply) => {
    const body = parse(z.object({ name: Name, email: Email, password: Password }), req.body);
    const [taken] = await db.select({ id: users.id }).from(users).where(eq(users.email, body.email));
    if (taken) throw conflict("An account with this email already exists.");
    const [user] = await db
      .insert(users)
      .values({ name: body.name, email: body.email, passwordHash: await hashPassword(body.password) })
      .onConflictDoNothing({ target: users.email })
      .returning();
    // Two sign-ups for the same address at once: the second one lands here.
    if (!user) throw conflict("An account with this email already exists.");
    await createSession(req, reply, user.id);
    sendVerificationEmail(user).catch((err) => req.log.error({ err }, "verification email failed"));
    return reply.status(201).send({ user: publicUser(user) });
  });

  app.post("/api/auth/login", authLimit, async (req, reply) => {
    const body = parse(z.object({ email: Email, password: z.string().min(1).max(200) }), req.body);
    const failures = Number(await redis.get(failKey(body.email))) || 0;
    if (failures >= MAX_FAILED_LOGINS) {
      throw tooMany(`Too many wrong passwords. Try again in ${LOCK_MINUTES} minutes, or reset your password.`);
    }
    const [user] = await db.select().from(users).where(eq(users.email, body.email));
    // Compare against a dummy hash when the user doesn't exist so timing doesn't reveal accounts.
    const ok = await verifyPassword(body.password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !ok) {
      // Counted for unknown emails too, so the lock doesn't reveal which addresses have accounts.
      await redis
        .multi()
        .incr(failKey(body.email))
        .expire(failKey(body.email), LOCK_MINUTES * 60)
        .exec();
      throw unauthorized("Email or password is incorrect.");
    }
    await redis.del(failKey(body.email));
    await createSession(req, reply, user.id);
    return { user: publicUser(user) };
  });

  /** Always answers the same way, so it can't be used to find out which emails have accounts. */
  app.post("/api/auth/forgot", authLimit, async (req) => {
    const body = parse(z.object({ email: Email }), req.body);
    // One email per address every 2 minutes, so the form can't be used to flood someone's inbox.
    const fresh = await redis.set(`forgot:${body.email}`, "1", "EX", 120, "NX");
    const [user] = fresh ? await db.select().from(users).where(eq(users.email, body.email)) : [];
    if (user) {
      // Only the newest link works.
      await db.delete(passwordResets).where(eq(passwordResets.userId, user.id));
      const token = randomToken();
      await db.insert(passwordResets).values({ id: sha256(token), userId: user.id, expiresAt: new Date(Date.now() + 3_600_000) });
      const link = appUrl(`/reset-password?token=${token}`);
      sendSystemMail(
        user.email,
        "Reset your Applora password",
        `Hi ${oneLine(user.name)},\n\nUse this link to choose a new password. It works once and expires in one hour.\n\n${link}\n\nIf you didn't ask for this, you can ignore this email.`,
      ).catch((err) => req.log.error({ err }, "password reset email failed"));
    }
    return { ok: true };
  });

  app.post("/api/auth/reset", authLimit, async (req, reply) => {
    const body = parse(z.object({ token: z.string().min(20).max(200), password: Password }), req.body);
    // Claiming the link and checking it happen in one statement, so two requests can't both use it.
    const [reset] = await db
      .update(passwordResets)
      .set({ usedAt: new Date() })
      .where(and(eq(passwordResets.id, sha256(body.token)), isNull(passwordResets.usedAt), gt(passwordResets.expiresAt, new Date())))
      .returning();
    if (!reset) throw badRequest("This reset link is invalid or has expired. Ask for a new one.");
    const [user] = await db.select().from(users).where(eq(users.id, reset.userId));
    await db
      .update(users)
      // The link arrived by email, which proves the address belongs to whoever opened it.
      .set({ passwordHash: await hashPassword(body.password), emailVerifiedAt: user?.emailVerifiedAt ?? new Date() })
      .where(eq(users.id, reset.userId));
    await db.delete(passwordResets).where(eq(passwordResets.userId, reset.userId));
    await db.delete(sessions).where(eq(sessions.userId, reset.userId));
    if (user) await redis.del(failKey(user.email));
    await createSession(req, reply, reset.userId);
    return { ok: true };
  });

  /**
   * Confirms the email address. The link has to be opened while signed in to the same account: someone who registered
   * another person's address can't get it confirmed by that person clicking a link they didn't ask for.
   */
  app.post("/api/auth/verify-email", authLimit, async (req) => {
    const body = parse(z.object({ token: z.string().min(20).max(200) }), req.body);
    if (!req.user) throw unauthorized("Log in to confirm your email.");
    const [row] = await db
      .update(emailVerifications)
      .set({ usedAt: new Date() })
      .where(
        and(
          eq(emailVerifications.id, sha256(body.token)),
          eq(emailVerifications.userId, req.user.id),
          eq(emailVerifications.email, req.user.email),
          isNull(emailVerifications.usedAt),
          gt(emailVerifications.expiresAt, new Date()),
        ),
      )
      .returning();
    if (!row) {
      if (req.user.emailVerifiedAt) return { ok: true, alreadyVerified: true };
      throw badRequest("This confirmation link is invalid, has expired, or belongs to another account. Ask for a new one.");
    }
    await db
      .update(users)
      .set({ emailVerifiedAt: req.user.emailVerifiedAt ?? new Date() })
      .where(eq(users.id, req.user.id));
    return { ok: true };
  });

  app.post("/api/auth/logout", async (req, reply) => {
    await destroySession(req, reply);
    return { ok: true };
  });

  await app.register(async (secured) => {
    requireAuth(secured);

    secured.get("/api/me", async (req) => {
      const user = req.user!;
      return {
        user: publicUser(user),
        usage: await usageFor(user),
        limits: limitsFor(user.plan),
        access: publicAccess(await resolveAccess(user)),
      };
    });

    secured.post("/api/me/verify-email/resend", { config: { rateLimit: { max: 5, timeWindow: "1 hour" } } }, async (req) => {
      if (req.user!.emailVerifiedAt) return { ok: true, alreadyVerified: true };
      const fresh = await redis.set(`verify-resend:${req.user!.id}`, "1", "EX", 60, "NX");
      if (!fresh) throw tooMany("We just sent one. Check your inbox and spam folder, or try again in a minute.");
      await sendVerificationEmail(req.user!);
      return { ok: true, sentTo: req.user!.email, mailpit: systemMailCaught };
    });

    secured.patch("/api/me", async (req) => {
      const body = parse(z.object({ name: Name, emailReminders: z.boolean() }).partial(), req.body);
      if (Object.keys(body).length === 0) return { user: publicUser(req.user!) };
      const [user] = await db.update(users).set(body).where(eq(users.id, req.user!.id)).returning();
      return { user: publicUser(user!) };
    });

    secured.post("/api/me/password", authLimit, async (req) => {
      const body = parse(z.object({ current: z.string(), next: Password }), req.body);
      if (!(await verifyPassword(body.current, req.user!.passwordHash))) throw badRequest("Current password is incorrect.");
      await db
        .update(users)
        .set({ passwordHash: await hashPassword(body.next) })
        .where(eq(users.id, req.user!.id));
      // Old reset links stop working once the password is changed.
      await db.delete(passwordResets).where(eq(passwordResets.userId, req.user!.id));
      // Sign out every other device.
      const current = sha256(req.cookies.ap_session ?? "");
      const all = await db.select({ id: sessions.id }).from(sessions).where(eq(sessions.userId, req.user!.id));
      for (const s of all) if (s.id !== current) await db.delete(sessions).where(eq(sessions.id, s.id));
      return { ok: true };
    });

    secured.delete("/api/me", authLimit, async (req, reply) => {
      const body = parse(z.object({ password: z.string() }), req.body);
      if (!(await verifyPassword(body.password, req.user!.passwordHash))) throw badRequest("Password is incorrect.");
      const files = await db.select({ key: resumes.storageKey }).from(resumes).where(eq(resumes.userId, req.user!.id));
      await db.delete(users).where(eq(users.id, req.user!.id));
      await Promise.allSettled(files.map((f) => storage.delete(f.key)));
      reply.clearCookie("ap_session", { path: "/" });
      return { ok: true };
    });
  });
};
