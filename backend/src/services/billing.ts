import { eq } from "drizzle-orm";
import Stripe from "stripe";
import { paymentConfig, type StripeConfig } from "./paymentSettings.js";
import { db } from "../db/index.js";
import { users, type User } from "../db/schema.js";
import { appUrl } from "../lib/auth.js";
import { badRequest, notConfigured } from "../lib/errors.js";

/** One client per secret key, so a key changed on the admin page is used from the next request. */
const clients = new Map<string, Stripe>();
export const stripeFor = (secretKey: string) => {
  let c = clients.get(secretKey);
  if (!c) clients.set(secretKey, (c = new Stripe(secretKey)));
  return c;
};

async function stripeSetup(): Promise<{ stripe: Stripe; cfg: StripeConfig }> {
  const cfg = (await paymentConfig()).stripe;
  if (!cfg) throw notConfigured("Card payments through Stripe aren't set up. An admin can add Stripe on the Admin page, under Payments.");
  return { stripe: stripeFor(cfg.secretKey), cfg };
}

export async function createCheckout(user: User): Promise<string> {
  const { stripe: s, cfg } = await stripeSetup();
  const session = await s.checkout.sessions.create({
    mode: "subscription",
    line_items: [{ price: cfg.priceId, quantity: 1 }],
    success_url: appUrl("/billing?upgraded=1"),
    cancel_url: appUrl("/billing"),
    client_reference_id: user.id,
    allow_promotion_codes: true,
    subscription_data: { metadata: { userId: user.id } },
    ...(user.stripeCustomerId ? { customer: user.stripeCustomerId } : { customer_email: user.email }),
  });
  if (!session.url) throw new Error("Stripe returned no checkout URL.");
  return session.url;
}

export async function createPortal(user: User): Promise<string> {
  if (!user.stripeCustomerId) throw badRequest("You don't have a billing account yet.");
  const { stripe } = await stripeSetup();
  const session = await stripe.billingPortal.sessions.create({
    customer: user.stripeCustomerId,
    return_url: appUrl("/billing"),
  });
  return session.url;
}

function periodEnd(sub: Stripe.Subscription): Date | null {
  // Newer Stripe API versions keep the period on subscription items.
  const item = sub.items?.data?.[0] as (Stripe.SubscriptionItem & { current_period_end?: number }) | undefined;
  const legacy = (sub as unknown as { current_period_end?: number }).current_period_end;
  const ts = item?.current_period_end ?? legacy;
  return ts ? new Date(ts * 1000) : null;
}

async function applySubscription(sub: Stripe.Subscription) {
  const customerId = typeof sub.customer === "string" ? sub.customer : sub.customer.id;
  const active = ["active", "trialing", "past_due"].includes(sub.status);
  const where = sub.metadata?.userId ? eq(users.id, sub.metadata.userId) : eq(users.stripeCustomerId, customerId);
  await db
    .update(users)
    .set({
      plan: active ? "pro" : "free",
      billingProvider: active ? "stripe" : null,
      stripeCustomerId: customerId,
      stripeSubscriptionId: active ? sub.id : null,
      planRenewsAt: active ? periodEnd(sub) : null,
    })
    .where(where);
}

export async function handleWebhook(rawBody: Buffer, signature: string | undefined) {
  const { stripe: s, cfg } = await stripeSetup();
  if (!cfg.webhookSecret) throw notConfigured("The Stripe webhook secret isn't set. Add it on the Admin page, under Payments.");
  if (!signature) throw badRequest("Missing Stripe signature.");
  let event: Stripe.Event;
  try {
    event = s.webhooks.constructEvent(rawBody, signature, cfg.webhookSecret);
  } catch {
    throw badRequest("Invalid Stripe signature.");
  }
  switch (event.type) {
    case "checkout.session.completed": {
      const session = event.data.object;
      if (session.mode === "subscription" && session.subscription && session.client_reference_id) {
        const customerId = typeof session.customer === "string" ? session.customer : session.customer?.id;
        await db
          .update(users)
          .set({ stripeCustomerId: customerId ?? null })
          .where(eq(users.id, session.client_reference_id));
        const subId = typeof session.subscription === "string" ? session.subscription : session.subscription.id;
        await applySubscription(await s.subscriptions.retrieve(subId));
      }
      break;
    }
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted":
      await applySubscription(event.data.object);
      break;
    default:
      break;
  }
  return event.type;
}
