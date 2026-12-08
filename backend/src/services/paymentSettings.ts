import { eq } from "drizzle-orm";
import { z } from "zod";
import { config, devMode } from "../config.js";
import { db } from "../db/index.js";
import { paymentSettings } from "../db/schema.js";
import { decryptJson, encryptJson } from "../lib/crypto.js";
import { badRequest } from "../lib/errors.js";

/**
 * Payment gateway settings, kept in the database so admins can change them without a deploy. Secrets are encrypted
 * with ENCRYPTION_KEY and never sent back to the browser: admins see whether one is saved and its last four characters.
 * Stripe falls back to backend/.env when nobody has saved Stripe settings yet, so existing setups keep working.
 */

export type PaymentProvider = "stripe" | "sslcommerz";
export const PAYMENT_PROVIDERS: PaymentProvider[] = ["stripe", "sslcommerz"];

export type StripeConfig = { secretKey: string; webhookSecret: string | null; priceId: string; source: "database" | "env" };
export type SslCommerzConfig = { storeId: string; storePassword: string; sandbox: boolean; priceBdt: number; days: number };
export type PaymentConfig = { stripe: StripeConfig | null; sslcommerz: SslCommerzConfig | null };

/** What each provider stores. Secrets are encrypted; options are plain. */
const FIELDS = {
  stripe: {
    options: z.object({ priceId: z.string().trim().max(200).default("") }),
    secrets: ["secretKey", "webhookSecret"] as const,
  },
  sslcommerz: {
    options: z.object({
      storeId: z.string().trim().max(100).default(""),
      sandbox: z.boolean().default(true),
      priceBdt: z.number().min(0).max(1_000_000).default(0),
      days: z.number().int().min(1).max(366).default(30),
    }),
    secrets: ["storePassword"] as const,
  },
};

type Row = typeof paymentSettings.$inferSelect;
type Secrets = Record<string, string>;

const readSecrets = (row: Row | undefined): Secrets => {
  if (!row?.secrets) return {};
  try {
    return decryptJson<Secrets>(row.secrets);
  } catch {
    // Encrypted with a different ENCRYPTION_KEY: treat as not saved, so the admin is asked to enter it again.
    return {};
  }
};

let cache: { at: number; value: PaymentConfig } | null = null;
const CACHE_MS = 30_000;

export function invalidatePaymentConfig() {
  cache = null;
}

/** The gateways that can take payments right now, with everything needed to call them. */
export async function paymentConfig(): Promise<PaymentConfig> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.value;
  const rows = await db.select().from(paymentSettings);
  const byProvider = new Map(rows.map((r) => [r.provider, r]));

  const stripeRow = byProvider.get("stripe");
  let stripe: StripeConfig | null = null;
  if (stripeRow) {
    const s = readSecrets(stripeRow);
    const o = FIELDS.stripe.options.parse(stripeRow.options);
    if (stripeRow.enabled && s.secretKey && o.priceId) {
      stripe = { secretKey: s.secretKey, webhookSecret: s.webhookSecret || null, priceId: o.priceId, source: "database" };
    }
  } else if (config.STRIPE_SECRET_KEY && config.STRIPE_PRO_PRICE_ID) {
    stripe = { secretKey: config.STRIPE_SECRET_KEY, webhookSecret: config.STRIPE_WEBHOOK_SECRET ?? null, priceId: config.STRIPE_PRO_PRICE_ID, source: "env" };
  }

  const sslRow = byProvider.get("sslcommerz");
  let sslcommerz: SslCommerzConfig | null = null;
  if (sslRow?.enabled) {
    const s = readSecrets(sslRow);
    const o = FIELDS.sslcommerz.options.parse(sslRow.options);
    if (o.storeId && s.storePassword && o.priceBdt > 0) {
      sslcommerz = { storeId: o.storeId, storePassword: s.storePassword, sandbox: o.sandbox, priceBdt: o.priceBdt, days: o.days };
    }
  }

  const value = { stripe, sslcommerz };
  cache = { at: Date.now(), value };
  return value;
}

/** Without any gateway, local development upgrades instantly so the app can be tried end to end. */
export async function billingDevMode() {
  const c = await paymentConfig();
  return devMode && !c.stripe && !c.sslcommerz;
}

const hint = (v: string | undefined) => (v ? `…${v.slice(-4)}` : null);

/** What the admin Payments tab shows: settings, which secrets are saved (as hints), and whether each gateway is live. */
export async function adminPaymentSettings() {
  const rows = await db.select().from(paymentSettings);
  const live = await paymentConfig();
  return PAYMENT_PROVIDERS.map((provider) => {
    const row = rows.find((r) => r.provider === provider);
    const secrets = readSecrets(row);
    const options = FIELDS[provider].options.parse(row?.options ?? {});
    const envFallback = provider === "stripe" && !row && live.stripe?.source === "env";
    return {
      provider,
      enabled: row?.enabled ?? envFallback,
      options: envFallback ? { ...options, priceId: config.STRIPE_PRO_PRICE_ID ?? "" } : options,
      secrets: Object.fromEntries(
        FIELDS[provider].secrets.map((k) => [k, envFallback ? hint(k === "secretKey" ? config.STRIPE_SECRET_KEY : config.STRIPE_WEBHOOK_SECRET) : hint(secrets[k])]),
      ),
      /** Ready means enabled and complete: checkout will offer it. */
      ready: Boolean(live[provider]),
      source: envFallback ? ("env" as const) : row ? ("database" as const) : null,
      updatedAt: row?.updatedAt ?? null,
      updatedBy: row?.updatedBy ?? null,
    };
  });
}

const SaveBody = z.object({
  enabled: z.boolean(),
  options: z.record(z.string(), z.unknown()).default({}),
  /** A new value replaces the saved one; an empty string clears it; a missing key keeps it. */
  secrets: z.record(z.string(), z.string().max(500)).default({}),
});

export async function savePaymentSettings(provider: PaymentProvider, body: unknown, adminEmail: string) {
  const input = SaveBody.parse(body);
  const fields = FIELDS[provider];
  const parsed = fields.options.safeParse(input.options);
  if (!parsed.success) throw badRequest(`Check the ${provider === "stripe" ? "Stripe" : "SSLCommerz"} settings: ${parsed.error.issues[0]?.message}`);

  const [row] = await db.select().from(paymentSettings).where(eq(paymentSettings.provider, provider));
  const secrets: Secrets = { ...readSecrets(row) };
  for (const key of fields.secrets) {
    const v = input.secrets[key];
    if (v === undefined) continue;
    if (v.trim()) secrets[key] = v.trim();
    else delete secrets[key];
  }

  // Turning a gateway on needs everything it takes to charge someone.
  if (input.enabled) {
    if (provider === "stripe") {
      const o = parsed.data as z.infer<typeof FIELDS.stripe.options>;
      if (!secrets.secretKey) throw badRequest("Add the Stripe secret key before turning Stripe on.");
      if (!/^(sk|rk)_(test|live)_/.test(secrets.secretKey)) throw badRequest("The Stripe secret key starts with sk_test_, sk_live_ or rk_.");
      if (!/^price_/.test(o.priceId)) throw badRequest("Add the Stripe price ID for Pro. It starts with price_.");
      if (secrets.webhookSecret && !/^whsec_/.test(secrets.webhookSecret)) throw badRequest("The Stripe webhook secret starts with whsec_.");
    } else {
      const o = parsed.data as z.infer<typeof FIELDS.sslcommerz.options>;
      if (!o.storeId || !secrets.storePassword) throw badRequest("Add the SSLCommerz store ID and store password before turning it on.");
      if (o.priceBdt < 10) throw badRequest("Set the Pro price in BDT. SSLCommerz takes payments of 10 BDT or more.");
    }
  }

  const values = {
    enabled: input.enabled,
    options: parsed.data as Record<string, unknown>,
    secrets: Object.keys(secrets).length ? encryptJson(secrets) : null,
    updatedBy: adminEmail,
  };
  await db
    .insert(paymentSettings)
    .values({ provider, ...values })
    .onConflictDoUpdate({ target: paymentSettings.provider, set: { ...values, updatedAt: new Date() } });
  invalidatePaymentConfig();
}

/** The saved settings for one gateway whether or not it's turned on, for the admin's "Test connection". */
export async function savedPaymentSettings(provider: PaymentProvider) {
  const [row] = await db.select().from(paymentSettings).where(eq(paymentSettings.provider, provider));
  const secrets = readSecrets(row);
  if (provider === "stripe") {
    const o = FIELDS.stripe.options.parse(row?.options ?? {});
    // Before anything is saved, test what backend/.env has.
    if (!row && config.STRIPE_SECRET_KEY) return { provider, secretKey: config.STRIPE_SECRET_KEY, priceId: config.STRIPE_PRO_PRICE_ID ?? "" };
    return { provider, secretKey: secrets.secretKey ?? "", priceId: o.priceId };
  }
  const o = FIELDS.sslcommerz.options.parse(row?.options ?? {});
  return { provider, storeId: o.storeId, storePassword: secrets.storePassword ?? "", sandbox: o.sandbox, priceBdt: o.priceBdt, days: o.days };
}
