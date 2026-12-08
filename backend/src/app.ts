import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import multipart from "@fastify/multipart";
import rateLimit from "@fastify/rate-limit";
import Fastify, { LogController, type FastifyError } from "fastify";
import { z, ZodError } from "zod";
import { config, features, isProd } from "./config.js";
import { billingDevMode, paymentConfig } from "./services/paymentSettings.js";
import { pool } from "./db/index.js";
import { registerAuth } from "./lib/auth.js";
import { captureError } from "./lib/errorLog.js";
import { AppError } from "./lib/errors.js";
import { parse } from "./lib/validate.js";
import { PLANS } from "./lib/plans.js";
import { redis } from "./queues.js";
import { apiKeyRoutes } from "./routes/apiKeys.js";
import { adminRoutes } from "./routes/admin.js";
import { applicationRoutes } from "./routes/applications.js";
import { authRoutes } from "./routes/auth.js";
import { autoApplyRoutes } from "./routes/autoApply.js";
import { billingRoutes } from "./routes/billing.js";
import { connectionRoutes } from "./routes/connections.js";
import { crmRoutes } from "./routes/crm.js";
import { dashboardRoutes } from "./routes/dashboard.js";
import { facebookRoutes } from "./routes/facebook.js";
import { jobRoutes } from "./routes/jobs.js";
import { researchRoutes } from "./routes/research.js";
import { resumeRoutes } from "./routes/resumes.js";
import { roleRoutes } from "./routes/roles.js";

export async function buildApp() {
  const app = Fastify({
    logger:
      config.NODE_ENV === "test"
        ? false
        : {
            level: config.LOG_LEVEL,
            redact: ["req.headers.cookie", "req.headers.authorization"],
            transport: isProd ? undefined : { target: "pino-pretty", options: { translateTime: "HH:MM:ss", ignore: "pid,hostname" } },
          },
    // Only the proxies we run in front of the API are trusted for X-Forwarded-For. See TRUSTED_PROXY_HOPS in config.ts.
    trustProxy: (_address: string, hop: number) => hop < config.TRUSTED_PROXY_HOPS,
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: 1_000_000,
  });

  await app.register(helmet, { contentSecurityPolicy: false });
  await app.register(cors, { origin: config.APP_URL, credentials: true });
  await app.register(cookie);
  await app.register(rateLimit, {
    max: 300,
    timeWindow: "1 minute",
    redis: config.NODE_ENV === "test" ? undefined : redis,
    nameSpace: "ap-rl-",
    // Runs after the session is read, so signed-in requests are limited per account. An account can't be faked the way an
    // X-Forwarded-For address can. Signed-out requests (login, register, reset) fall back to the client address.
    hook: "preHandler",
    keyGenerator: (req) => (req.user ? `u:${req.user.id}` : `ip:${req.ip}`),
  });
  await app.register(multipart, { limits: { fileSize: config.MAX_UPLOAD_MB * 1024 * 1024, files: 1, fields: 10 } });

  // Accept an empty JSON body (for example a DELETE sent with a JSON content type).
  app.removeContentTypeParser("application/json");
  app.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) => {
    if (body === "") return done(null, {});
    try {
      done(null, JSON.parse(body as string));
    } catch {
      const err = new Error("Request body is not valid JSON.") as Error & { statusCode: number };
      err.statusCode = 400;
      done(err, undefined);
    }
  });

  registerAuth(app);

  app.setErrorHandler((err: FastifyError | AppError | ZodError, req, reply) => {
    if (err instanceof AppError) {
      return reply.status(err.statusCode).send({ error: { code: err.code, message: err.message, details: err.details } });
    }
    if (err instanceof ZodError) {
      const first = err.issues[0];
      const message = first ? `${first.path.join(".") || "input"}: ${first.message}` : "Invalid input.";
      return reply.status(400).send({ error: { code: "validation", message, details: err.issues } });
    }
    const status = (err as FastifyError).statusCode ?? 500;
    if (status >= 500) {
      req.log.error(err);
      void captureError(err, {
        source: "api",
        where: `${req.method} ${req.routeOptions.url ?? req.url.split("?")[0]}`,
        userId: req.user?.id,
      });
    }
    const message =
      status === 413 || (err as FastifyError).code === "FST_REQ_FILE_TOO_LARGE"
        ? `File is larger than ${config.MAX_UPLOAD_MB} MB.`
        : status >= 500
          ? "Something went wrong on our side. Please try again."
          : err.message;
    return reply.status(status === 413 || (err as FastifyError).code === "FST_REQ_FILE_TOO_LARGE" ? 413 : status).send({
      error: { code: (err as FastifyError).code ?? "error", message },
    });
  });

  app.addHook("onResponse", async (req, reply) => {
    if (req.url === "/api/health") return;
    req.log.info(`${req.method} ${req.url.split("?")[0]} ${reply.statusCode} ${Math.round(reply.elapsedTime)}ms`);
  });

  app.get("/api/health", async () => {
    await pool.query("select 1");
    await redis.ping();
    return { ok: true };
  });

  /** Crashes in the browser (from the error pages), so they show up next to server errors on the admin page. */
  app.post("/api/client-errors", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req) => {
    const body = parse(
      z.object({
        message: z.string().max(2000),
        stack: z.string().max(8000).optional(),
        path: z.string().max(300).optional(),
        digest: z.string().max(100).optional(),
      }),
      req.body,
    );
    await captureError(new Error(body.message || "Unknown browser error"), {
      source: "web",
      where: body.path?.split("?")[0] ?? null,
      userId: req.user?.id,
      stack: body.stack ?? (body.digest ? `digest ${body.digest}` : null),
    });
    return { ok: true };
  });

  app.get("/api/meta", async () => {
    const gateways = await paymentConfig();
    return {
      features: { ...features, stripe: Boolean(gateways.stripe), sslcommerz: Boolean(gateways.sslcommerz), billingDevMode: await billingDevMode() },
      plans: PLANS,
    };
  });

  await app.register(authRoutes);
  await app.register(dashboardRoutes);
  await app.register(roleRoutes);
  await app.register(resumeRoutes);
  await app.register(jobRoutes);
  await app.register(researchRoutes);
  await app.register(applicationRoutes);
  await app.register(autoApplyRoutes);
  await app.register(connectionRoutes);
  await app.register(billingRoutes);
  await app.register(apiKeyRoutes);
  await app.register(facebookRoutes);
  await app.register(crmRoutes);
  await app.register(adminRoutes);

  return app;
}
