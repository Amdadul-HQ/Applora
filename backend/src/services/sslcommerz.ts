import { and, eq, lt } from "drizzle-orm";
import { db } from "../db/index.js";
import { autoApplyRules, payments, users, type User } from "../db/schema.js";
import { appUrl } from "../lib/auth.js";
import { randomToken } from "../lib/crypto.js";
import { AppError, badRequest, conflict, notConfigured } from "../lib/errors.js";
import { paymentConfig, type SslCommerzConfig } from "./paymentSettings.js";

/**
 * SSLCommerz: bKash, Nagad, Rocket, cards and internet banking in Bangladesh. Payments are one-off, so each one buys
 * `days` of Pro (30 by default), added after any Pro time the user still has.
 *
 * Flow: we create a session and send the user to SSLCommerz; SSLCommerz posts the result to our success/fail/cancel
 * address and, separately, to the IPN address. A payment only counts after SSLCommerz's validation API confirms it,
 * with the same transaction id, currency and at least the amount we asked for.
 */

const host = (c: Pick<SslCommerzConfig, "sandbox">) => (c.sandbox ? "https://sandbox.sslcommerz.com" : "https://securepay.sslcommerz.com");

async function sslSetup(): Promise<SslCommerzConfig> {
  const c = (await paymentConfig()).sslcommerz;
  if (!c) throw notConfigured("SSLCommerz isn't set up. An admin can add it on the Admin page, under Payments.");
  return c;
}

type InitResponse = { status?: string; failedreason?: string; GatewayPageURL?: string; sessionkey?: string };

/** Opens a payment session. Used for checkout and, with a throwaway transaction id, to test the store's credentials. */
export async function initSession(
  c: SslCommerzConfig,
  p: { tranId: string; amount: string; name: string; email: string; userId: string },
): Promise<string> {
  const body = new URLSearchParams({
    store_id: c.storeId,
    store_passwd: c.storePassword,
    total_amount: p.amount,
    currency: "BDT",
    tran_id: p.tranId,
    success_url: appUrl("/api/billing/sslcommerz/success"),
    fail_url: appUrl("/api/billing/sslcommerz/fail"),
    cancel_url: appUrl("/api/billing/sslcommerz/cancel"),
    ipn_url: appUrl("/api/billing/sslcommerz/ipn"),
    product_name: `Applora Pro, ${c.days} days`,
    product_category: "Software subscription",
    product_profile: "non-physical-goods",
    shipping_method: "NO",
    num_of_item: "1",
    cus_name: p.name.slice(0, 50) || "Applora user",
    cus_email: p.email,
    // SSLCommerz requires an address and phone; Applora doesn't collect them, and they don't matter for software.
    cus_add1: "Not provided",
    cus_city: "Dhaka",
    cus_postcode: "1000",
    cus_country: "Bangladesh",
    cus_phone: "01700000000",
    value_a: p.userId,
  });
  let res: Response;
  try {
    res = await fetch(`${host(c)}/gwprocess/v4/api.php`, { method: "POST", body, signal: AbortSignal.timeout(20_000) });
  } catch {
    throw new AppError(502, "payment_unavailable", "SSLCommerz didn't answer. Try again in a minute.");
  }
  const data = (await res.json().catch(() => ({}))) as InitResponse;
  if (data.status !== "SUCCESS" || !data.GatewayPageURL) {
    throw new AppError(502, "payment_failed", `SSLCommerz refused the payment: ${data.failedreason ?? `status ${res.status}`}.`);
  }
  return data.GatewayPageURL;
}

export const formatBdt = (n: number) => n.toFixed(2);

/** Starts a payment for Pro and returns the SSLCommerz page to send the user to. */
export async function createSslCheckout(user: User): Promise<string> {
  const c = await sslSetup();
  // Two subscriptions would bill twice for the same months.
  if (user.billingProvider === "stripe" && user.stripeSubscriptionId) {
    throw conflict("You already pay for Pro by card through Stripe. Manage it from Manage billing.");
  }
  const tranId = `APL${Date.now().toString(36).toUpperCase()}${randomToken(6).replace(/[^A-Za-z0-9]/g, "")}`;
  const amount = formatBdt(c.priceBdt);
  await db.insert(payments).values({ userId: user.id, provider: "sslcommerz", tranId, amount, currency: "BDT", days: c.days });
  return initSession(c, { tranId, amount, name: user.name, email: user.email, userId: user.id });
}

type Validation = {
  status?: string;
  tran_id?: string;
  amount?: string;
  currency?: string;
  card_type?: string;
  val_id?: string;
};

async function validate(c: SslCommerzConfig, valId: string): Promise<Validation> {
  const params = new URLSearchParams({ val_id: valId, store_id: c.storeId, store_passwd: c.storePassword, format: "json" });
  const res = await fetch(`${host(c)}/validator/api/validationserverAPI.php?${params}`, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new AppError(502, "payment_unavailable", "SSLCommerz's validation service didn't answer.");
  return (await res.json()) as Validation;
}

export type SslResult = "paid" | "already_paid" | "failed" | "cancelled" | "unknown";

/**
 * Handles a result posted by SSLCommerz (the browser's return, or the IPN). Safe to call more than once for the same
 * payment: only the first confirmed call extends Pro.
 */
export async function completeSslPayment(fields: Record<string, string | undefined>, outcome: "success" | "fail" | "cancel" | "ipn"): Promise<SslResult> {
  const tranId = fields.tran_id;
  if (!tranId) return "unknown";
  const [payment] = await db.select().from(payments).where(eq(payments.tranId, tranId));
  if (!payment) return "unknown";
  if (payment.status === "paid") return "already_paid";

  if (outcome === "fail" || outcome === "cancel" || (outcome === "ipn" && fields.status && !/^VALID/i.test(fields.status))) {
    const status = outcome === "cancel" || fields.status === "CANCELLED" ? "cancelled" : "failed";
    await db.update(payments).set({ status }).where(and(eq(payments.id, payment.id), eq(payments.status, "pending")));
    return status;
  }

  if (!fields.val_id) return "failed";
  const c = await sslSetup();
  const v = await validate(c, fields.val_id);
  const ok =
    (v.status === "VALID" || v.status === "VALIDATED") &&
    v.tran_id === payment.tranId &&
    (v.currency ?? "BDT") === payment.currency &&
    Number(v.amount) + 0.01 >= Number(payment.amount);
  if (!ok) {
    await db.update(payments).set({ status: "failed" }).where(and(eq(payments.id, payment.id), eq(payments.status, "pending")));
    return "failed";
  }

  return db.transaction(async (tx) => {
    // Only one of the browser return and the IPN gets to mark it paid and extend Pro.
    const [claimed] = await tx
      .update(payments)
      .set({ status: "paid", valId: v.val_id ?? fields.val_id, method: v.card_type ?? null, paidAt: new Date() })
      .where(and(eq(payments.id, payment.id), eq(payments.status, "pending")))
      .returning();
    if (!claimed) return "already_paid" as const;
    const [user] = await tx.select().from(users).where(eq(users.id, payment.userId)).for("update");
    const now = Date.now();
    const from = user?.plan === "pro" && user.planRenewsAt && user.planRenewsAt.getTime() > now ? user.planRenewsAt.getTime() : now;
    await tx
      .update(users)
      .set({ plan: "pro", billingProvider: "sslcommerz", planRenewsAt: new Date(from + payment.days * 86_400_000) })
      .where(eq(users.id, payment.userId));
    return "paid" as const;
  });
}

/** Ends Pro for SSLCommerz users whose paid time ran out, and pauses their auto-apply like a downgrade does. */
export async function expireSslPlans(now = new Date()) {
  const expired = await db
    .update(users)
    .set({ plan: "free", billingProvider: null, planRenewsAt: null })
    .where(and(eq(users.billingProvider, "sslcommerz"), eq(users.plan, "pro"), lt(users.planRenewsAt, now)))
    .returning({ id: users.id });
  for (const u of expired) await db.update(autoApplyRules).set({ active: false }).where(eq(autoApplyRules.userId, u.id));
  return expired.length;
}

/** Checks a store ID and password by opening (and abandoning) a session for the configured price. */
export async function testSslCommerz(c: SslCommerzConfig) {
  if (!c.storeId || !c.storePassword) throw badRequest("Save the store ID and password first.");
  await initSession(c, { tranId: `TEST${Date.now()}`, amount: formatBdt(Math.max(10, c.priceBdt)), name: "Applora test", email: "test@applora.local", userId: "test" });
  return { ok: true as const, message: `SSLCommerz ${c.sandbox ? "sandbox" : "live"} accepted the store ID and password.` };
}
