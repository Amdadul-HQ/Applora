import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app.js";
import { db, pool } from "../src/db/index.js";
import { paymentSettings, payments, users } from "../src/db/schema.js";
import { redis } from "../src/queues.js";
import { invalidatePaymentConfig } from "../src/services/paymentSettings.js";
import { expireSslPlans } from "../src/services/sslcommerz.js";

let app: FastifyInstance;
const H = { "x-requested-with": "Applora" };
const STORE_PASSWORD = "store-pass-not-real-9876";

async function signUp(email: string, admin = false) {
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/register",
    headers: H,
    payload: { name: "Pay Tester", email, password: "correct-horse-42" },
  });
  expect(res.statusCode).toBe(201);
  await pool.query("update users set email_verified_at = now(), is_admin = $2 where email = $1", [email, admin]);
  return `ap_session=${res.cookies.find((c) => c.name === "ap_session")!.value}`;
}
const call = (cookie: string, method: "GET" | "POST" | "PUT", url: string, payload?: unknown) =>
  app.inject({ method, url, headers: { ...H, cookie }, payload: payload as never });

/** SSLCommerz answers: session creation, then validation for whatever val_id is asked. */
function fakeSslCommerz(validation: Record<string, string>) {
  const fetchMock = vi.fn(async (url: string | URL) => {
    const u = String(url);
    if (u.includes("/gwprocess/v4/api.php")) {
      return new Response(JSON.stringify({ status: "SUCCESS", GatewayPageURL: "https://sandbox.sslcommerz.com/EasyCheckOut/abc" }));
    }
    if (u.includes("/validator/api/validationserverAPI.php")) return new Response(JSON.stringify(validation));
    return new Response("not found", { status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeAll(async () => {
  await redis.flushdb();
  await db.delete(paymentSettings);
  invalidatePaymentConfig();
  app = await buildApp();
});
afterEach(() => vi.unstubAllGlobals());
afterAll(async () => {
  await db.delete(paymentSettings);
  await app.close();
  await pool.end();
  redis.disconnect();
});

describe("payment settings on the admin page", () => {
  let admin: string;
  let member: string;
  beforeAll(async () => {
    admin = await signUp("pay-admin@test.dev", true);
    member = await signUp("pay-member@test.dev");
  });

  it("is only for admins", async () => {
    expect((await call(member, "GET", "/api/admin/payments")).statusCode).toBe(404);
  });

  it("won't turn a gateway on without what it needs", async () => {
    const res = await call(admin, "PUT", "/api/admin/payments/sslcommerz", { enabled: true, options: { storeId: "teststore" } });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toMatch(/store ID and store password/);
    const stripe = await call(admin, "PUT", "/api/admin/payments/stripe", { enabled: true, options: { priceId: "price_1" }, secrets: { secretKey: "nope" } });
    expect(stripe.statusCode).toBe(400);
  });

  it("saves secrets encrypted and shows only their last characters", async () => {
    const res = await call(admin, "PUT", "/api/admin/payments/sslcommerz", {
      enabled: true,
      options: { storeId: "teststore", sandbox: true, priceBdt: 2300, days: 30 },
      secrets: { storePassword: STORE_PASSWORD },
    });
    expect(res.statusCode).toBe(200);
    const ssl = res.json().providers.find((p: { provider: string }) => p.provider === "sslcommerz");
    expect(ssl).toMatchObject({ enabled: true, ready: true, secrets: { storePassword: "…9876" }, options: { storeId: "teststore", priceBdt: 2300 } });
    expect(JSON.stringify(res.json())).not.toContain(STORE_PASSWORD);

    const [row] = await db.select().from(paymentSettings).where(eq(paymentSettings.provider, "sslcommerz"));
    expect(row!.secrets).toMatch(/^v1\./);
    expect(row!.secrets).not.toContain(STORE_PASSWORD);

    // Saving again without the password keeps the saved one.
    await call(admin, "PUT", "/api/admin/payments/sslcommerz", { enabled: true, options: { storeId: "teststore", sandbox: true, priceBdt: 2500 } });
    const again = (await call(admin, "GET", "/api/admin/payments")).json();
    expect(again.providers.find((p: { provider: string }) => p.provider === "sslcommerz")).toMatchObject({ ready: true, secrets: { storePassword: "…9876" } });
    expect(again.urls.sslcommerzIpn).toMatch(/\/api\/billing\/sslcommerz\/ipn$/);
  });

  it("tests the store's credentials with SSLCommerz", async () => {
    const fetchMock = fakeSslCommerz({});
    const res = await call(admin, "POST", "/api/admin/payments/sslcommerz/test");
    expect(res.json()).toMatchObject({ ok: true });
    const body = String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body);
    expect(body).toContain("store_id=teststore");
  });
});

describe("paying with SSLCommerz", () => {
  let cookie: string;
  let userId: string;
  beforeAll(async () => {
    cookie = await signUp("ssl-buyer@test.dev");
    userId = (await db.select({ id: users.id }).from(users).where(eq(users.email, "ssl-buyer@test.dev")))[0]!.id;
  });

  async function startPayment() {
    fakeSslCommerz({});
    const res = await call(cookie, "POST", "/api/billing/sslcommerz/checkout");
    expect(res.json().url).toContain("sslcommerz.com");
    const [p] = await db.select().from(payments).where(eq(payments.userId, userId)).orderBy(payments.createdAt);
    return (await db.select().from(payments).where(eq(payments.userId, userId))).at(-1) ?? p!;
  }

  const postBack = (outcome: string, form: Record<string, string>) =>
    app.inject({
      method: "POST",
      url: `/api/billing/sslcommerz/${outcome}`,
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams(form).toString(),
    });

  it("offers SSLCommerz on the billing page with its BDT price", async () => {
    const billing = (await call(cookie, "GET", "/api/billing")).json();
    expect(billing.sslcommerz).toEqual({ priceBdt: 2500, days: 30 });
    expect(billing.devMode).toBe(false);
  });

  it("upgrades to Pro once SSLCommerz confirms the payment, only once", async () => {
    const payment = await startPayment();
    expect(payment).toMatchObject({ status: "pending", amount: "2500.00", currency: "BDT" });

    fakeSslCommerz({ status: "VALID", tran_id: payment.tranId, amount: "2500.00", currency: "BDT", card_type: "BKASH-BKash", val_id: "v1" });
    const res = await postBack("success", { tran_id: payment.tranId, val_id: "v1", status: "VALID" });
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toMatch(/\/billing\?upgraded=1$/);

    const [user] = await db.select().from(users).where(eq(users.id, userId));
    expect(user).toMatchObject({ plan: "pro", billingProvider: "sslcommerz" });
    const days = (user!.planRenewsAt!.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29.9);
    const [paid] = await db.select().from(payments).where(eq(payments.tranId, payment.tranId));
    expect(paid).toMatchObject({ status: "paid", method: "BKASH-BKash" });

    // The IPN for the same payment doesn't add another 30 days.
    const ipn = await postBack("ipn", { tran_id: payment.tranId, val_id: "v1", status: "VALID" });
    expect(ipn.json()).toMatchObject({ result: "already_paid" });
    const [after] = await db.select().from(users).where(eq(users.id, userId));
    expect(after!.planRenewsAt!.getTime()).toBe(user!.planRenewsAt!.getTime());
  });

  it("adds a second payment after the time already paid for", async () => {
    const [before] = await db.select().from(users).where(eq(users.id, userId));
    const payment = await startPayment();
    fakeSslCommerz({ status: "VALIDATED", tran_id: payment.tranId, amount: "2500.00", currency: "BDT" });
    await postBack("success", { tran_id: payment.tranId, val_id: "v2" });
    const [after] = await db.select().from(users).where(eq(users.id, userId));
    expect(after!.planRenewsAt!.getTime() - before!.planRenewsAt!.getTime()).toBeCloseTo(30 * 86_400_000, -4);
  });

  it("refuses a payment SSLCommerz doesn't vouch for, or for less than the price", async () => {
    const payment = await startPayment();
    fakeSslCommerz({ status: "VALID", tran_id: payment.tranId, amount: "10.00", currency: "BDT" });
    const res = await postBack("success", { tran_id: payment.tranId, val_id: "v3" });
    expect(res.headers.location).toMatch(/payment=failed$/);
    const [p] = await db.select().from(payments).where(eq(payments.tranId, payment.tranId));
    expect(p!.status).toBe("failed");

    const forged = await startPayment();
    fakeSslCommerz({ status: "INVALID_TRANSACTION" });
    await postBack("success", { tran_id: forged.tranId, val_id: "made-up" });
    expect((await db.select().from(payments).where(eq(payments.tranId, forged.tranId)))[0]!.status).toBe("failed");
  });

  it("records a cancelled payment and sends the user back", async () => {
    const payment = await startPayment();
    const res = await postBack("cancel", { tran_id: payment.tranId, status: "CANCELLED" });
    expect(res.headers.location).toMatch(/payment=cancelled$/);
    expect((await db.select().from(payments).where(eq(payments.tranId, payment.tranId)))[0]!.status).toBe("cancelled");
  });

  it("moves the user back to Free when the paid time runs out", async () => {
    await db.update(users).set({ planRenewsAt: new Date(Date.now() - 1000) }).where(eq(users.id, userId));
    expect(await expireSslPlans()).toBeGreaterThanOrEqual(1);
    const [user] = await db.select().from(users).where(eq(users.id, userId));
    expect(user).toMatchObject({ plan: "free", billingProvider: null });
  });
});
