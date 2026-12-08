import { eq } from "drizzle-orm";
import type { FastifyPluginAsync } from "fastify";
import { billingDevMode, features } from "../config.js";
import { db } from "../db/index.js";
import { autoApplyRules, users } from "../db/schema.js";
import { appUrl, publicUser, requireAuth } from "../lib/auth.js";
import { forbidden } from "../lib/errors.js";
import { limitsFor, PLANS } from "../lib/plans.js";
import { createCheckout, createPortal, handleWebhook } from "../services/billing.js";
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

  await app.register(async (secured) => {
    requireAuth(secured);

    secured.get("/api/billing", async (req) => {
      const user = req.user!;
      return {
        user: publicUser(user),
        plan: user.plan,
        plans: PLANS,
        limits: limitsFor(user.plan),
        usage: await usageFor(user),
        stripeEnabled: features.stripe,
        devMode: billingDevMode,
        hasBillingAccount: Boolean(user.stripeCustomerId),
      };
    });

    secured.post("/api/billing/checkout", async (req) => {
      if (billingDevMode) {
        await db
          .update(users)
          .set({ plan: "pro", planRenewsAt: new Date(Date.now() + 30 * 86_400_000) })
          .where(eq(users.id, req.user!.id));
        return { url: appUrl("/billing?upgraded=1"), devMode: true };
      }
      return { url: await createCheckout(req.user!) };
    });

    secured.post("/api/billing/portal", async (req) => {
      return { url: await createPortal(req.user!) };
    });

    /** Development only: switch back to Free without Stripe. */
    secured.post("/api/billing/downgrade", async (req) => {
      if (!billingDevMode) throw forbidden("Manage your subscription in the billing portal.");
      await db.update(users).set({ plan: "free", planRenewsAt: null }).where(eq(users.id, req.user!.id));
      await db.update(autoApplyRules).set({ active: false }).where(eq(autoApplyRules.userId, req.user!.id));
      return { ok: true };
    });
  });
};
