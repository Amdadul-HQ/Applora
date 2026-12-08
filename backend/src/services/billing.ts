import { eq } from "drizzle-orm";
import Stripe from "stripe";
import { config, features } from "../config.js";
import { db } from "../db/index.js";
import { users, type User } from "../db/schema.js";
import { appUrl } from "../lib/auth.js";
import { badRequest, notConfigured } from "../lib/errors.js";

let stripe: Stripe | null = null;
export function stripeClient(): Stripe {
  if (!features.stripe) throw notConfigured("Billing isn't set up. Add STRIPE_SECRET_KEY and STRIPE_PRO_PRICE_ID to backend/.env.");
  stripe ??= new Stripe(config.STRIPE_SECRET_KEY!);
  return stripe;
}

export async function createCheckout(user: User): Promise<string> {
  const s = stripeClient();
  const session = await s.checkout.sessions.create({
    mode: "subscription",
    line_items: [{ price: config.STRIPE_PRO_PRICE_ID!, quantity: 1 }],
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
  const session = await stripeClient().billingPortal.sessions.create({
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
      stripeCustomerId: customerId,
      stripeSubscriptionId: active ? sub.id : null,
      planRenewsAt: active ? periodEnd(sub) : null,
    })
    .where(where);
}

export async function handleWebhook(rawBody: Buffer, signature: string | undefined) {
  if (!config.STRIPE_WEBHOOK_SECRET) throw notConfigured("STRIPE_WEBHOOK_SECRET is not set.");
  if (!signature) throw badRequest("Missing Stripe signature.");
  const s = stripeClient();
  let event: Stripe.Event;
  try {
    event = s.webhooks.constructEvent(rawBody, signature, config.STRIPE_WEBHOOK_SECRET);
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
