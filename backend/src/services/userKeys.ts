import { and, eq } from "drizzle-orm";
import { config } from "../config.js";
import { db } from "../db/index.js";
import { userApiKeys, users, type User } from "../db/schema.js";
import { decryptJson, encryptJson } from "../lib/crypto.js";
import { badRequest, notFound } from "../lib/errors.js";
import { limitsFor } from "../lib/plans.js";
import { AI_INFO, AI_PROVIDERS, checkAiKey, isAiProvider, type AiCheck, type AiKeyInput, type AiProvider } from "./aiProviders.js";

export type SearchKeyProvider = "serpapi" | "jsearch" | "adzuna";
export type KeyProvider = AiProvider | SearchKeyProvider;
export const SEARCH_PROVIDERS: SearchKeyProvider[] = ["serpapi", "jsearch", "adzuna"];
export const KEY_PROVIDERS: KeyProvider[] = [...AI_PROVIDERS, ...SEARCH_PROVIDERS];
export const isKeyProvider = (p: string): p is KeyProvider => (KEY_PROVIDERS as string[]).includes(p);

/** What the user pastes. Adzuna needs an app ID; a custom AI server needs its address and model. */
export type KeySecret = { apiKey: string; appId?: string };
export type KeySource = "own" | "platform";
export type ResolvedKey = KeySecret & { source: KeySource };
export type ResolvedAiKey = {
  provider: AiProvider;
  apiKey: string;
  model: string;
  baseUrl: string;
  source: KeySource;
  liveSearch: boolean;
};

type Info = {
  kind: "ai" | "search";
  label: string;
  unlocks: string;
  getUrl: string;
  needsAppId?: boolean;
  needsBaseUrl?: boolean;
  needsModel?: boolean;
  keyPrefix?: string;
  liveSearch?: boolean;
  testCost: string;
};

const AI_UNLOCKS = "AI company research, AI-written application emails and AI reading of pasted posts";

export const KEY_INFO: Record<KeyProvider, Info> = {
  ...(Object.fromEntries(
    AI_PROVIDERS.map((p) => [
      p,
      {
        kind: "ai",
        label: AI_INFO[p].label,
        unlocks: AI_UNLOCKS,
        getUrl: AI_INFO[p].getUrl,
        keyPrefix: AI_INFO[p].keyPrefix,
        liveSearch: AI_INFO[p].liveSearch,
        needsBaseUrl: p === "custom",
        needsModel: p === "custom",
        testCost: AI_INFO[p].testCost,
      } satisfies Info,
    ]),
  ) as Record<AiProvider, Info>),
  serpapi: {
    kind: "search",
    label: "SerpApi (Google Jobs)",
    unlocks: "Job search on Google Jobs, which includes LinkedIn, Indeed and Glassdoor posts",
    getUrl: "https://serpapi.com/manage-api-key",
    testCost: "Checking the key is free.",
  },
  jsearch: {
    kind: "search",
    label: "JSearch (RapidAPI)",
    unlocks: "Job search across Google for Jobs, LinkedIn, Indeed and Glassdoor",
    getUrl: "https://rapidapi.com/letscrape-6bRBa3QguO5/api/jsearch",
    testCost: "Checking the key uses 1 request from your JSearch quota.",
  },
  adzuna: {
    kind: "search",
    label: "Adzuna",
    unlocks: "Job search with posted or estimated salaries",
    getUrl: "https://developer.adzuna.com/admin/applications",
    needsAppId: true,
    testCost: "Checking the key uses 1 request from your Adzuna quota.",
  },
};

/** Per-user limits when the user pays the provider directly. They only guard against abuse of our servers. */
export const OWN_KEY_LIMITS = { researchPerMonth: 300, searchesPerDay: 50 };

// ---------------------------------------------------------------- checks

export type VerifyResult = { ok: true; note?: string } | { ok: false; error: string };

/** Checks are kept on objects so tests can replace the network calls. */
export const aiKeyChecker: { check: (p: AiProvider, input: AiKeyInput) => Promise<AiCheck> } = { check: checkAiKey };

export const keyVerifiers: Record<SearchKeyProvider, (s: KeySecret) => Promise<VerifyResult>> = {
  async serpapi(s) {
    const res = await fetch(`https://serpapi.com/account.json?api_key=${encodeURIComponent(s.apiKey)}`, {
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string; plan_searches_left?: number; total_searches_left?: number };
    if (!res.ok || body.error) return { ok: false, error: `SerpApi rejected this key${body.error ? `: ${body.error}` : "."}` };
    const left = body.total_searches_left ?? body.plan_searches_left;
    return { ok: true, note: left !== undefined ? `${left} searches left this month.` : undefined };
  },
  async jsearch(s) {
    const res = await fetch("https://jsearch.p.rapidapi.com/search?query=developer&page=1&num_pages=1", {
      headers: { "X-RapidAPI-Key": s.apiKey, "X-RapidAPI-Host": "jsearch.p.rapidapi.com" },
      signal: AbortSignal.timeout(20_000),
    });
    if (res.status === 401 || res.status === 403)
      return { ok: false, error: "RapidAPI rejected this key, or you haven't subscribed to JSearch." };
    if (!res.ok) return { ok: false, error: `JSearch answered with status ${res.status}.` };
    return { ok: true };
  },
  async adzuna(s) {
    if (!s.appId) return { ok: false, error: "Adzuna needs the app ID as well as the key." };
    const params = new URLSearchParams({ app_id: s.appId, app_key: s.apiKey, results_per_page: "1", what: "developer" });
    const res = await fetch(`https://api.adzuna.com/v1/api/jobs/gb/search/1?${params}`, { signal: AbortSignal.timeout(20_000) });
    if (res.status === 401 || res.status === 403) return { ok: false, error: "Adzuna rejected this app ID and key." };
    if (!res.ok) return { ok: false, error: `Adzuna answered with status ${res.status}.` };
    return { ok: true };
  },
};

// ---------------------------------------------------------------- storage

const hintFor = (key: string) => `…${key.slice(-4)}`;

export type SaveInput = { apiKey: string; appId?: string; baseUrl?: string; model?: string };

export async function saveUserKey(userId: string, provider: KeyProvider, input: SaveInput) {
  const apiKey = input.apiKey.trim();
  const appId = input.appId?.trim();
  const info = KEY_INFO[provider];
  if (provider === "anthropic" && !apiKey.startsWith("sk-ant-")) throw badRequest("Anthropic keys start with sk-ant-.");
  if (info.needsAppId && !appId) throw badRequest("Add the Adzuna app ID too.");

  let extra: { model: string | null; models: string[]; baseUrl: string | null } = { model: null, models: [], baseUrl: null };
  let note: string | undefined;
  if (isAiProvider(provider)) {
    const check = await aiKeyChecker.check(provider, { apiKey, baseUrl: input.baseUrl, model: input.model });
    if (!check.ok) throw badRequest(check.error);
    extra = { model: check.model, models: check.models, baseUrl: check.baseUrl };
    note = [`Using ${check.model}.`, check.note].filter(Boolean).join(" ");
  } else {
    const secret = appId ? { apiKey, appId } : { apiKey };
    const check = await keyVerifiers[provider](secret);
    if (!check.ok) throw badRequest(check.error);
    note = check.note;
  }

  const secret: KeySecret = appId ? { apiKey, appId } : { apiKey };
  const values = { secret: encryptJson(secret), hint: hintFor(apiKey), status: "ok" as const, lastError: null, ...extra };
  await db
    .insert(userApiKeys)
    .values({ userId, provider, ...values })
    .onConflictDoUpdate({ target: [userApiKeys.userId, userApiKeys.provider], set: { ...values, updatedAt: new Date() } });

  // The first AI key a user adds becomes the one Applora uses.
  if (isAiProvider(provider)) {
    const [u] = await db.select({ aiProvider: users.aiProvider }).from(users).where(eq(users.id, userId));
    if (!u?.aiProvider) await db.update(users).set({ aiProvider: provider }).where(eq(users.id, userId));
  }
  return { note };
}

export async function removeUserKey(userId: string, provider: KeyProvider) {
  await db.delete(userApiKeys).where(and(eq(userApiKeys.userId, userId), eq(userApiKeys.provider, provider)));
  const [u] = await db.select({ aiProvider: users.aiProvider }).from(users).where(eq(users.id, userId));
  if (u?.aiProvider === provider) {
    // Fall back to another saved AI key, if there is one.
    const rest = await db.select({ provider: userApiKeys.provider }).from(userApiKeys).where(eq(userApiKeys.userId, userId));
    const next = AI_PROVIDERS.find((p) => rest.some((r) => r.provider === p)) ?? null;
    await db.update(users).set({ aiProvider: next }).where(eq(users.id, userId));
  }
}

/** Changes the model for a saved AI key. It must be one the key can reach. */
export async function setKeyModel(userId: string, provider: AiProvider, model: string) {
  const [row] = await db
    .select()
    .from(userApiKeys)
    .where(and(eq(userApiKeys.userId, userId), eq(userApiKeys.provider, provider)));
  if (!row) throw notFound("Key");
  if (provider !== "custom" && row.models.length > 0 && !row.models.includes(model))
    throw badRequest("That model isn't available for this key.");
  await db.update(userApiKeys).set({ model }).where(eq(userApiKeys.id, row.id));
}

/** Chooses which saved AI key Applora uses. */
export async function setAiProvider(userId: string, provider: AiProvider) {
  const [row] = await db
    .select({ id: userApiKeys.id })
    .from(userApiKeys)
    .where(and(eq(userApiKeys.userId, userId), eq(userApiKeys.provider, provider)));
  if (!row) throw badRequest("Add a key for that provider first.");
  await db.update(users).set({ aiProvider: provider }).where(eq(users.id, userId));
}

export async function listUserKeys(userId: string) {
  const rows = await db.select().from(userApiKeys).where(eq(userApiKeys.userId, userId));
  return rows.map((r) => ({
    provider: r.provider,
    hint: r.hint,
    model: r.model,
    models: r.models,
    status: r.status,
    lastError: r.lastError,
    lastUsedAt: r.lastUsedAt,
    updatedAt: r.updatedAt,
  }));
}

export async function markKeyInvalid(userId: string, provider: KeyProvider, error: string) {
  await db
    .update(userApiKeys)
    .set({ status: "invalid", lastError: error.slice(0, 300) })
    .where(and(eq(userApiKeys.userId, userId), eq(userApiKeys.provider, provider)));
}

export async function markKeyUsed(userId: string, provider: KeyProvider) {
  await db
    .update(userApiKeys)
    .set({ lastUsedAt: new Date(), status: "ok", lastError: null })
    .where(and(eq(userApiKeys.userId, userId), eq(userApiKeys.provider, provider)));
}

// ---------------------------------------------------------------- access rules

export type Access = {
  keys: Record<SearchKeyProvider, ResolvedKey | null>;
  /** The AI key to use, or null when AI isn't available. */
  ai: ResolvedAiKey | null;
  ownSearch: boolean;
  researchPerMonth: number;
  searchesPerDay: number;
  aiEmails: boolean;
};

function platformSearchKey(provider: SearchKeyProvider): KeySecret | null {
  switch (provider) {
    case "serpapi":
      return config.SERPAPI_KEY ? { apiKey: config.SERPAPI_KEY } : null;
    case "jsearch":
      return config.JSEARCH_API_KEY ? { apiKey: config.JSEARCH_API_KEY } : null;
    case "adzuna":
      return config.ADZUNA_APP_ID && config.ADZUNA_APP_KEY ? { apiKey: config.ADZUNA_APP_KEY, appId: config.ADZUNA_APP_ID } : null;
  }
}

/**
 * Works out which key each feature uses for this user.
 * A user's own key always wins, so the provider bills them instead of us.
 * AI: the user's chosen AI key, else any saved AI key, else the platform's Claude key on Pro.
 * Search: the user's key, else the platform's key, on every plan within plan limits.
 */
export async function resolveAccess(user: Pick<User, "id" | "plan"> & { aiProvider?: User["aiProvider"] }): Promise<Access> {
  const [rows, prefRow] = await Promise.all([
    db.select().from(userApiKeys).where(eq(userApiKeys.userId, user.id)),
    user.aiProvider === undefined
      ? db.select({ aiProvider: users.aiProvider }).from(users).where(eq(users.id, user.id))
      : Promise.resolve([{ aiProvider: user.aiProvider }]),
  ]);
  const preferred = prefRow[0]?.aiProvider ?? null;
  const limits = limitsFor(user.plan);
  const byProvider = new Map(rows.map((r) => [r.provider, r]));

  const keys = {} as Record<SearchKeyProvider, ResolvedKey | null>;
  for (const p of SEARCH_PROVIDERS) {
    const row = byProvider.get(p);
    // A personal key the provider rejected falls back to the platform key until the user replaces it.
    if (row && row.status !== "invalid") keys[p] = { ...decryptJson<KeySecret>(row.secret), source: "own" };
    else {
      const platform = platformSearchKey(p);
      keys[p] = platform ? { ...platform, source: "platform" } : null;
    }
  }

  let ai: ResolvedAiKey | null = null;
  const order = [preferred, ...AI_PROVIDERS].filter((p): p is AiProvider => Boolean(p) && isAiProvider(p as string));
  for (const p of order) {
    const row = byProvider.get(p);
    if (row && row.model && row.baseUrl) {
      ai = {
        provider: p,
        apiKey: decryptJson<KeySecret>(row.secret).apiKey,
        model: row.model,
        baseUrl: row.baseUrl,
        source: "own",
        liveSearch: AI_INFO[p].liveSearch,
      };
      break;
    }
  }
  if (!ai && user.plan === "pro" && config.ANTHROPIC_API_KEY) {
    ai = {
      provider: "anthropic",
      apiKey: config.ANTHROPIC_API_KEY,
      model: config.ANTHROPIC_MODEL,
      baseUrl: "https://api.anthropic.com",
      source: "platform",
      liveSearch: true,
    };
  }

  const ownAi = ai?.source === "own";
  const ownSearch = SEARCH_PROVIDERS.some((p) => keys[p]?.source === "own");
  return {
    keys,
    ai,
    ownSearch,
    researchPerMonth: ownAi ? OWN_KEY_LIMITS.researchPerMonth : limits.researchPerMonth,
    searchesPerDay: ownSearch ? Math.max(OWN_KEY_LIMITS.searchesPerDay, limits.searchesPerDay) : limits.searchesPerDay,
    aiEmails: ownAi || (Boolean(ai) && limits.aiEmails),
  };
}

/** A short, safe summary for the browser. Never includes key values. */
export const publicAccess = (a: Access) => ({
  ai: a.ai
    ? {
        enabled: true,
        source: a.ai.source,
        provider: a.ai.provider,
        providerLabel: AI_INFO[a.ai.provider].label,
        model: a.ai.model,
        liveSearch: a.ai.liveSearch,
      }
    : { enabled: false, source: null, provider: null, providerLabel: null, model: null, liveSearch: false },
  aiEmails: a.aiEmails,
  ownSearch: a.ownSearch,
  researchPerMonth: a.researchPerMonth,
  searchesPerDay: a.searchesPerDay,
  sources: Object.fromEntries(SEARCH_PROVIDERS.map((p) => [p, a.keys[p]?.source ?? null])) as Record<SearchKeyProvider, KeySource | null>,
});
