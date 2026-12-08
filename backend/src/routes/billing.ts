import { eq } from "drizzle-orm";
import type { FastifyPluginAsync } from "fastify";

import { db } from "../db/index.js";
import { autoApplyRules, users } from "../db/schema.js";
import { appUrl, publicUser, requireAuth } from "../lib/auth.js";
import { forbidden } from "../lib/errors.js";
import { limitsFor, PLANS } from "../lib/plans.js";
import { createCheckout, createPortal, handleWebhook } from "../services/billing.js";
import { billingDevMode, paymentConfig } from "../services/paymentSettings.js";
import { completeSslPayment, createSslCheckout, type SslResult } from "../services/sslcommerz.js";
import { usageFor } from "../services/usage.js";

export const billingRoutes: FastifyPluginAsync = async (app) => {
  // Stripe signs the raw body, so this route gets its own parser.
  await app.register(async (hook) => {
    hook.removeContentTypeParser("application/json");
    hook.addContentTypeParser("application/json", { parseAs: "buffer" }, (_req, body, done) => done(null, body));
    hook.post("/api/billing/webhook", async (req) => {
      const type = await handleWebhook(req.body as Buffer, req.headers["stripe-signature"] as string | undefined);
      return { received: true, type };
    });
  });

  // SSLCommerz posts its results as a form, from the customer's browser and from its own servers (IPN).
  await app.register(async (gateway) => {
    gateway.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string" }, (_req, body, done) => {
      done(null, Object.fromEntries(new URLSearchParams(body as string)));
    });
    const fields = (body: unknown) => (body && typeof body === "object" ? (body as Record<string, string>) : {});
    const back: Record<SslResult, string> = {
      paid: "/billing?upgraded=1",
      already_paid: "/billing?upgraded=1",
      failed: "/billing?payment=failed",
      cancelled: "/billing?payment=cancelled",
      unknown: "/billing?payment=failed",
    };
    for (const outcome of ["success", "fail", "cancel"] as const) {
      gateway.post(`/api/billing/sslcommerz/${outcome}`, async (req, reply) => {
        let result: SslResult = "failed";
        try {
          result = await completeSslPayment(fields(req.body), outcome);
        } catch (err) {
          req.log.error({ err }, "SSLCommerz return failed");
        }
        // 303 turns SSLCommerz's POST into a normal page load of the billing page.
        return reply.redirect(appUrl(back[result]), 303);
      });
    }
    gateway.post("/api/billing/sslcommerz/ipn", async (req) => {
      const result = await completeSslPayment(fields(req.body), "ipn");
      return { received: true, result };
    });
  });

  await app.register(async (secured) => {
    requireAuth(secured);

    secured.get("/api/billing", async (req) => {
      const user = req.user!;
      const gateways = await paymentConfig();
      return {
        user: publicUser(user),
        plan: user.plan,
        plans: PLANS,
        limits: limitsFor(user.plan),
        usage: await usageFor(user),
        stripeEnabled: Boolean(gateways.stripe),
        sslcommerz: gateways.sslcommerz ? { priceBdt: gateways.sslcommerz.priceBdt, days: gateways.sslcommerz.days } : null,
        billingProvider: user.billingProvider,
        devMode: await billingDevMode(),
        hasBillingAccount: Boolean(user.stripeCustomerId),
      };
    });

    secured.post("/api/billing/checkout", async (req) => {
      if (await billingDevMode()) {
        await db
          .update(users)
          .set({ plan: "pro", planRenewsAt: new Date(Date.now() + 30 * 86_400_000) })
          .where(eq(users.id, req.user!.id));
        return { url: appUrl("/billing?upgraded=1"), devMode: true };
      }
      return { url: await createCheckout(req.user!) };
    });

    secured.post("/api/billing/sslcommerz/checkout", async (req) => {
      return { url: await createSslCheckout(req.user!) };
    });

    secured.post("/api/billing/portal", async (req) => {
      return { url: await createPortal(req.user!) };
    });

    /** Development only: switch back to Free without Stripe. */
    secured.post("/api/billing/downgrade", async (req) => {
      if (!(await billingDevMode())) throw forbidden("Manage your subscription in the billing portal.");
      await db.update(users).set({ plan: "free", planRenewsAt: null, billingProvider: null }).where(eq(users.id, req.user!.id));
      await db.update(autoApplyRules).set({ active: false }).where(eq(autoApplyRules.userId, req.user!.id));
      return { ok: true };
    });
  });
};
