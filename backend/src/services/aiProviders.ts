import Anthropic from "@anthropic-ai/sdk";
import { allowPrivateNetwork } from "../config.js";
import { assertPublicHost, publicFetch } from "../lib/netGuard.js";

export type AiProvider =
  "anthropic" | "openai" | "gemini" | "glm" | "deepseek" | "mistral" | "groq" | "xai" | "openrouter" | "qwen" | "moonshot" | "custom";

export const AI_PROVIDERS: AiProvider[] = [
  "anthropic",
  "openai",
  "gemini",
  "glm",
  "deepseek",
  "mistral",
  "groq",
  "xai",
  "openrouter",
  "qwen",
  "moonshot",
  "custom",
];

type ProviderDef = {
  label: string;
  getUrl: string;
  /** API addresses to try, in order. The first one that accepts the key is saved. */
  baseUrls: string[];
  /** How a key is checked. "models" lists models (free). "chat" sends a one-token reply. */
  check: "anthropic" | "models" | "gemini" | "openrouter" | "chat";
  /** Model used for the one-token check, per address. */
  checkModel?: string[];
  /** Picks a sensible default from the models the key can reach. Earlier patterns win. */
  prefer: RegExp[];
  /** Models that aren't for chat, removed from the list. */
  exclude?: RegExp;
  /** Used when a provider has no model list. */
  knownModels?: string[];
  liveSearch: boolean;
  keyPrefix?: string;
  testCost: string;
};

const NOT_CHAT =
  /(embed|embedding|whisper|tts|transcribe|audio|realtime|image|dall-e|moderation|vision-preview|search-preview|computer-use|davinci|babbage|codex|guard|rerank|ocr|aqa|veo|imagen|lyria|learnlm)/i;

export const AI_INFO: Record<AiProvider, ProviderDef> = {
  anthropic: {
    label: "Anthropic (Claude)",
    getUrl: "https://console.anthropic.com/settings/keys",
    baseUrls: ["https://api.anthropic.com"],
    check: "anthropic",
    prefer: [/^claude-opus-5-5$/, /^claude-opus/, /^claude-sonnet/, /^claude-/],
    liveSearch: true,
    keyPrefix: "sk-ant-",
    testCost: "Checking the key is free.",
  },
  openai: {
    label: "OpenAI (ChatGPT)",
    getUrl: "https://platform.openai.com/api-keys",
    baseUrls: ["https://api.openai.com/v1"],
    check: "models",
    prefer: [/^gpt-6(?!.*(mini|nano))/, /^gpt-5\.\d+$/, /^gpt-5(?!.*(mini|nano|chat))/, /^gpt-5/, /^gpt-4\.1$/, /^gpt-4o$/],
    exclude: NOT_CHAT,
    liveSearch: true,
    keyPrefix: "sk-",
    testCost: "Checking the key is free.",
  },
  gemini: {
    label: "Google Gemini",
    getUrl: "https://aistudio.google.com/app/apikey",
    baseUrls: ["https://generativelanguage.googleapis.com/v1beta/openai"],
    check: "gemini",
    prefer: [/^gemini-\d+(\.\d+)?-pro$/, /^gemini-\d+(\.\d+)?-flash$/, /^gemini-.*-pro/, /^gemini-.*-flash(?!-lite)/, /^gemini-/],
    exclude: NOT_CHAT,
    liveSearch: true,
    keyPrefix: "AIza",
    testCost: "Checking the key is free.",
  },
  glm: {
    label: "GLM (Z.ai / Zhipu)",
    getUrl: "https://z.ai/manage-apikey/apikey-list",
    baseUrls: ["https://api.z.ai/api/paas/v4", "https://open.bigmodel.cn/api/paas/v4"],
    check: "chat",
    checkModel: ["glm-4.5-flash", "glm-4-flash"],
    prefer: [/^glm-5\.\d/, /^glm-5/, /^glm-4\.7$/, /^glm-4\.6$/],
    knownModels: ["glm-5.3", "glm-5.2", "glm-5.1", "glm-4.7", "glm-4.6", "glm-4.7-flash", "glm-4.5-flash"],
    liveSearch: false,
    testCost: "Checking the key sends a one-word reply on GLM's free model.",
  },
  deepseek: {
    label: "DeepSeek",
    getUrl: "https://platform.deepseek.com/api_keys",
    baseUrls: ["https://api.deepseek.com"],
    check: "models",
    prefer: [/^deepseek-chat$/, /^deepseek-/],
    liveSearch: false,
    keyPrefix: "sk-",
    testCost: "Checking the key is free.",
  },
  mistral: {
    label: "Mistral",
    getUrl: "https://console.mistral.ai/api-keys",
    baseUrls: ["https://api.mistral.ai/v1"],
    check: "models",
    prefer: [/^mistral-large-latest$/, /^mistral-medium-latest$/, /^mistral-small-latest$/, /^mistral-/],
    exclude: NOT_CHAT,
    liveSearch: false,
    testCost: "Checking the key is free.",
  },
  groq: {
    label: "Groq",
    getUrl: "https://console.groq.com/keys",
    baseUrls: ["https://api.groq.com/openai/v1"],
    check: "models",
    prefer: [/gpt-oss-120b/, /llama-4/, /llama-3\.3-70b/, /qwen/, /llama/],
    exclude: NOT_CHAT,
    liveSearch: false,
    keyPrefix: "gsk_",
    testCost: "Checking the key is free.",
  },
  xai: {
    label: "xAI (Grok)",
    getUrl: "https://console.x.ai",
    baseUrls: ["https://api.x.ai/v1"],
    check: "models",
    prefer: [/^grok-\d+(\.\d+)?$/, /^grok-\d+(?!.*(mini|image|vision))/, /^grok-/],
    exclude: NOT_CHAT,
    liveSearch: false,
    keyPrefix: "xai-",
    testCost: "Checking the key is free.",
  },
  openrouter: {
    label: "OpenRouter (many models)",
    getUrl: "https://openrouter.ai/settings/keys",
    baseUrls: ["https://openrouter.ai/api/v1"],
    check: "openrouter",
    prefer: [/^openrouter\/auto$/],
    knownModels: [
      "openrouter/auto",
      "anthropic/claude-opus-5.5",
      "openai/gpt-5.5",
      "google/gemini-3.8-flash",
      "z-ai/glm-5.2",
      "deepseek/deepseek-chat",
    ],
    liveSearch: false,
    keyPrefix: "sk-or-",
    testCost: "Checking the key is free.",
  },
  qwen: {
    label: "Qwen (Alibaba Cloud)",
    getUrl: "https://bailian.console.alibabacloud.com/?apiKey=1",
    baseUrls: ["https://dashscope-intl.aliyuncs.com/compatible-mode/v1", "https://dashscope.aliyuncs.com/compatible-mode/v1"],
    check: "models",
    checkModel: ["qwen-turbo", "qwen-turbo"],
    prefer: [/^qwen-max$/, /^qwen3-max/, /^qwen-plus$/, /^qwen3/, /^qwen/],
    exclude: NOT_CHAT,
    knownModels: ["qwen-max", "qwen-plus", "qwen-turbo"],
    liveSearch: false,
    keyPrefix: "sk-",
    testCost: "Checking the key is free.",
  },
  moonshot: {
    label: "Kimi (Moonshot)",
    getUrl: "https://platform.moonshot.ai/console/api-keys",
    baseUrls: ["https://api.moonshot.ai/v1", "https://api.moonshot.cn/v1"],
    check: "models",
    prefer: [/^kimi-k\d/, /^kimi-latest$/, /^moonshot-v1-128k$/, /^moonshot/],
    exclude: NOT_CHAT,
    liveSearch: false,
    keyPrefix: "sk-",
    testCost: "Checking the key is free.",
  },
  custom: {
    label: "Other (OpenAI-compatible)",
    getUrl: "https://platform.openai.com/docs/api-reference/chat",
    baseUrls: [],
    check: "models",
    prefer: [],
    exclude: NOT_CHAT,
    liveSearch: false,
    testCost: "Checking lists the server's models, or sends a one-word reply if it has no model list.",
  },
};

export const isAiProvider = (p: string): p is AiProvider => (AI_PROVIDERS as string[]).includes(p);

// ---------------------------------------------------------------- errors

/** An error answer from an AI provider, kept with its status so callers can explain it. */
export class AiHttpError extends Error {
  constructor(
    public provider: AiProvider,
    public status: number,
    public body: string,
  ) {
    super(`${AI_INFO[provider].label} answered ${status}: ${body.slice(0, 200)}`);
  }
  get isAuth() {
    return (
      this.status === 401 ||
      this.status === 403 ||
      /(invalid|incorrect|wrong).{0,20}(api.?key|token)|API_KEY_INVALID|unauthori[sz]ed|authentication/i.test(this.body)
    );
  }
  get isQuota() {
    return this.status === 402 || /insufficient.{0,20}(balance|quota|credit)|exceeded your current quota|余额不足/i.test(this.body);
  }
  get isRateLimit() {
    return this.status === 429 && !this.isQuota;
  }
  /** The provider is overloaded rather than the account being limited, e.g. GLM's free tier answering "1305 overloaded". */
  get isBusy() {
    return (
      [500, 502, 503, 504, 529].includes(this.status) ||
      (this.status === 429 && !this.isQuota && /overload|1305|capacity|try again later|busy/i.test(this.body))
    );
  }
  /** Worth sending again after a pause: busy servers and short rate limits. Never bad keys or missing credit. */
  get isTransient() {
    return this.isBusy || this.isRateLimit;
  }
}

/** Pauses before each retry of a busy or rate-limited AI call: about 50 seconds in all. */
const RETRY_DELAYS_MS = [2_000, 6_000, 15_000, 25_000];

/**
 * Sends a request again while the provider answers "busy" or "rate limited". Free tiers (GLM's flash models above all)
 * refuse a good share of calls for a few seconds at a time; without this, AI features fail at random.
 */
async function withRetry<T>(send: () => Promise<T>, delays: number[] = RETRY_DELAYS_MS): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await send();
    } catch (err) {
      if (!(err instanceof AiHttpError && err.isTransient) || attempt >= delays.length) throw err;
      await new Promise((r) => setTimeout(r, delays[attempt]! * (0.75 + Math.random() * 0.5)));
    }
  }
}

/** Largest answer read from an AI endpoint. Real replies are far smaller; the cap stops a hostile endpoint from filling memory. */
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

async function readCapped(res: Response): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new Error("the answer was too large");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * One HTTP call to an AI provider. Redirects are refused, because an API never needs them and they could lead somewhere else.
 * A custom address the user typed connects only to public addresses checked at connect time (see publicOnlyAgent).
 */
async function call(provider: AiProvider, url: string, init: RequestInit, timeoutMs = 120_000) {
  const opts = { ...init, redirect: "error" as const, signal: AbortSignal.timeout(timeoutMs) };
  const res = provider === "custom" ? ((await publicFetch(url, opts as object)) as unknown as Response) : await fetch(url, opts);
  const text = await readCapped(res);
  if (!res.ok) throw new AiHttpError(provider, res.status, text);
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("the answer wasn't valid JSON");
  }
}

const bearer = (apiKey: string) => ({ Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" });

// ---------------------------------------------------------------- models

/** Sorts model names so newer version numbers come first. */
function byVersionDesc(a: string, b: string) {
  const v = (s: string) => (s.match(/\d+(\.\d+)?/g) ?? []).map(Number);
  const va = v(a);
  const vb = v(b);
  for (let i = 0; i < Math.max(va.length, vb.length); i++) {
    const d = (vb[i] ?? 0) - (va[i] ?? 0);
    if (d) return d;
  }
  return a.length - b.length;
}

export function pickDefaultModel(provider: AiProvider, models: string[]): string | null {
  const sorted = [...models].sort(byVersionDesc);
  for (const re of AI_INFO[provider].prefer) {
    const hit = sorted.find((m) => re.test(m));
    if (hit) return hit;
  }
  return sorted[0] ?? null;
}

function cleanModels(provider: AiProvider, ids: string[]) {
  const ex = AI_INFO[provider].exclude;
  return [...new Set(ids.map((m) => m.replace(/^models\//, "")))]
    .filter((m) => !ex || !ex.test(m))
    .sort(byVersionDesc)
    .slice(0, 150);
}

// ---------------------------------------------------------------- key checks

export type AiKeyInput = { apiKey: string; baseUrl?: string; model?: string };
export type AiCheck = { ok: true; baseUrl: string; models: string[]; model: string; note?: string } | { ok: false; error: string };

const rejected = (provider: AiProvider) =>
  `${AI_INFO[provider].label} rejected this key. Check that you copied all of it and that it hasn't been revoked.`;

/** The provider's own error code, such as GLM's "1000", so the user can look it up with the provider. */
function providerCode(body: string): string | null {
  const m = /"(?:code|type)"\s*:\s*"?([A-Za-z0-9_.-]{1,40})"?/.exec(body);
  return m?.[1] ?? null;
}

function explain(provider: AiProvider, err: unknown): string {
  if (err instanceof AiHttpError) {
    if (err.isAuth) {
      const code = providerCode(err.body);
      const where = AI_INFO[provider].getUrl ? ` If it still fails, create a new key at ${new URL(AI_INFO[provider].getUrl!).host}.` : "";
      return `${rejected(provider)}${code ? ` (${AI_INFO[provider].label} error ${code}.)` : ""}${where}`;
    }
    if (err.isQuota) return `${AI_INFO[provider].label} accepted the key, but the account has no credit left. Add credit and try again.`;
    if (err.status === 404) return `${AI_INFO[provider].label} couldn't find that model or address.`;
    if (err.isBusy) return `${AI_INFO[provider].label} is overloaded right now, so the key couldn't be checked. Try again in a minute.`;
    return `${AI_INFO[provider].label} answered with an error (${err.status}). Try again in a minute.`;
  }
  // fetch wraps the real reason (such as a refused address) in "fetch failed".
  const cause = err instanceof Error && err.cause instanceof Error ? err.cause.message : null;
  const reason = cause ?? (err instanceof Error ? err.message : String(err));
  // Only short, known reasons: the raw error from a user-chosen address shouldn't be echoed back.
  const safe =
    /^(That API address isn't allowed\.|Couldn't find the API "[^"]{1,200}"\.|the answer was too large|the answer wasn't valid JSON|.*timed? ?out.*)$/i.test(
      reason,
    )
      ? reason
      : "the connection failed";
  return `Couldn't reach ${AI_INFO[provider].label}: ${safe}`;
}

/** One-token reply: proves the key works when a provider has no model list. */
async function pingChat(provider: AiProvider, baseUrl: string, apiKey: string, model: string) {
  // Shorter pauses than real work: someone is waiting on the "Test and save" button.
  await withRetry(() => pingChatOnce(provider, baseUrl, apiKey, model), [2_000, 5_000, 8_000]);
}

async function pingChatOnce(provider: AiProvider, baseUrl: string, apiKey: string, model: string) {
  await call(
    provider,
    `${baseUrl}/chat/completions`,
    {
      method: "POST",
      headers: bearer(apiKey),
      body: JSON.stringify({ model, messages: [{ role: "user", content: "Reply with OK." }], max_tokens: 1 }),
    },
    30_000,
  );
}

/** Tests a key against the provider for real, and finds the models it can use. */
export async function checkAiKey(provider: AiProvider, input: AiKeyInput): Promise<AiCheck> {
  const def = AI_INFO[provider];
  const apiKey = input.apiKey.trim();

  let bases = def.baseUrls;
  if (provider === "custom") {
    const base = (input.baseUrl ?? "").trim().replace(/\/+$/, "");
    let url: URL;
    try {
      url = new URL(base);
    } catch {
      return { ok: false, error: "Enter the API address, for example https://api.together.xyz/v1." };
    }
    if (!allowPrivateNetwork && url.protocol !== "https:") return { ok: false, error: "The API address must start with https://." };
    try {
      await assertPublicHost(url.hostname, "API");
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : "That address isn't allowed." };
    }
    if (!input.model?.trim()) return { ok: false, error: "Enter the model name to use." };
    bases = [base];
  }

  let lastError: unknown = null;
  for (const [i, baseUrl] of bases.entries()) {
    try {
      let models: string[] = [];
      if (def.check === "anthropic") {
        const page = await new Anthropic({ apiKey, authToken: null, maxRetries: 0, timeout: 15_000 }).models.list({ limit: 100 });
        models = page.data.map((m) => m.id);
      } else if (def.check === "gemini") {
        // Gemini's own model list is more reliable than its OpenAI-compatible one.
        const data = await call(
          provider,
          `https://generativelanguage.googleapis.com/v1beta/models?pageSize=200&key=${encodeURIComponent(apiKey)}`,
          {},
          15_000,
        );
        models = (data.models ?? [])
          .filter((m: { supportedGenerationMethods?: string[] }) => m.supportedGenerationMethods?.includes("generateContent"))
          .map((m: { name: string }) => m.name);
      } else if (def.check === "openrouter") {
        await call(provider, `${baseUrl}/key`, { headers: bearer(apiKey) }, 15_000);
        models = def.knownModels ?? [];
      } else if (def.check === "chat") {
        await pingChat(provider, baseUrl, apiKey, def.checkModel?.[i] ?? def.checkModel?.[0] ?? input.model!);
        models = def.knownModels ?? [];
      } else {
        try {
          const data = await call(provider, `${baseUrl}/models`, { headers: bearer(apiKey) }, 15_000);
          models = (data.data ?? data.models ?? []).map((m: { id?: string; name?: string }) => m.id ?? m.name ?? "").filter(Boolean);
        } catch (err) {
          // Some compatible servers have no model list. A one-token reply still proves the key.
          if (err instanceof AiHttpError && (err.status === 404 || err.status === 405)) {
            const model = input.model?.trim() || def.checkModel?.[i] || def.knownModels?.[0];
            if (!model) throw err;
            await pingChat(provider, baseUrl, apiKey, model);
            models = def.knownModels ?? [model];
          } else throw err;
        }
      }

      models = cleanModels(provider, models);
      if (provider === "custom") models = [...new Set([input.model!.trim(), ...models])];
      const wanted = input.model?.trim();
      let model =
        wanted && (models.includes(wanted) || provider === "custom" || models.length === 0) ? wanted : pickDefaultModel(provider, models);
      if (!model) return { ok: false, error: `${def.label} accepted the key, but it has no chat models available.` };
      const notes: string[] = [];
      if (bases.length > 1 && i > 0) notes.push(`Connected through ${new URL(baseUrl).host}.`);

      // The check ran on a free model. An account without credit can't use the paid default, and every AI feature
      // would then fail with "insufficient balance", so fall back to the free model and say so.
      const freeModel = def.check === "chat" ? (def.checkModel?.[i] ?? def.checkModel?.[0]) : undefined;
      if (freeModel && model !== freeModel) {
        try {
          await pingChat(provider, baseUrl, apiKey, model);
        } catch (err) {
          // Anything else (a busy server, a rate limit) says nothing about the account; the key already passed.
          if (!(err instanceof AiHttpError && err.isQuota))
            return { ok: true, baseUrl, models, model, note: notes.length ? notes.join(" ") : undefined };
          notes.push(
            `Your ${def.label} account has no credit for ${model}, so Applora uses the free ${freeModel}. Add credit to switch models later.`,
          );
          model = freeModel;
          if (!models.includes(freeModel)) models = [...models, freeModel];
        }
      }
      return { ok: true, baseUrl, models, model, note: notes.length ? notes.join(" ") : undefined };
    } catch (err) {
      lastError = err;
      // An address that refuses the key may be the wrong region, so try the next one.
      const authFail = err instanceof AiHttpError && err.isAuth;
      const isAnthropicAuth = err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError;
      if (isAnthropicAuth) return { ok: false, error: rejected(provider) };
      if (!authFail || i === bases.length - 1) break;
    }
  }
  return { ok: false, error: explain(provider, lastError) };
}

// ---------------------------------------------------------------- OpenAI-compatible chat

export type ChatKey = { provider: AiProvider; apiKey: string; model: string; baseUrl: string };

/** Sends one chat request to any OpenAI-compatible API and returns the reply text. */
export async function chatComplete(
  key: ChatKey,
  opts: { system: string; user: string; json: boolean; maxTokens: number },
): Promise<string> {
  const body: Record<string, unknown> = {
    model: key.model,
    messages: [
      { role: "system", content: opts.system },
      { role: "user", content: opts.user },
    ],
  };
  // OpenAI's newer models only accept max_completion_tokens.
  body[key.provider === "openai" ? "max_completion_tokens" : "max_tokens"] = opts.maxTokens;
  if (opts.json) body.response_format = { type: "json_object" };
  const headers = { ...bearer(key.apiKey), ...(key.provider === "openrouter" ? { "X-Title": "Applora" } : {}) };

  // Long answers from slow free models (a company report on GLM's flash model) can take minutes.
  const send = () =>
    withRetry(() =>
      call(key.provider, `${key.baseUrl}/chat/completions`, { method: "POST", headers, body: JSON.stringify(body) }, 300_000),
    );
  let data;
  try {
    data = await send();
  } catch (err) {
    // A few compatible servers reject JSON mode. Retry once without it; the prompt still asks for JSON.
    if (opts.json && err instanceof AiHttpError && err.status === 400 && /response_format|json/i.test(err.body)) {
      delete body.response_format;
      data = await send();
    } else throw err;
  }
  const content = data.choices?.[0]?.message?.content;
  const text = Array.isArray(content) ? content.map((c: { text?: string }) => c.text ?? "").join("") : String(content ?? "");
  if (!text.trim()) throw new Error(`${AI_INFO[key.provider].label} returned an empty reply.`);
  return text;
}

// ---------------------------------------------------------------- web research

export type ResearchNotes = { notes: string; sources: { title: string; url: string }[]; liveSearch: boolean };

/** OpenAI's Responses API with its web search tool. */
export async function openaiWebResearch(key: ChatKey, system: string, prompt: string): Promise<ResearchNotes> {
  const data = await call(
    "openai",
    `${key.baseUrl}/responses`,
    {
      method: "POST",
      headers: bearer(key.apiKey),
      body: JSON.stringify({ model: key.model, instructions: system, input: prompt, tools: [{ type: "web_search" }] }),
    },
    300_000,
  );
  let notes = "";
  const sources = new Map<string, string>();
  for (const item of data.output ?? []) {
    if (item.type !== "message") continue;
    for (const c of item.content ?? []) {
      if (c.type === "output_text") {
        notes += c.text ?? "";
        for (const a of c.annotations ?? []) if (a.type === "url_citation" && a.url) sources.set(a.url, a.title ?? a.url);
      }
    }
  }
  return { notes, sources: [...sources].map(([url, title]) => ({ url, title })), liveSearch: true };
}

/** Gemini with Google Search grounding, through Gemini's own API. */
export async function geminiWebResearch(key: ChatKey, system: string, prompt: string): Promise<ResearchNotes> {
  const data = await call(
    "gemini",
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(key.model)}:generateContent?key=${encodeURIComponent(key.apiKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        tools: [{ google_search: {} }],
      }),
    },
    300_000,
  );
  const cand = data.candidates?.[0];
  const notes = (cand?.content?.parts ?? []).map((p: { text?: string }) => p.text ?? "").join("");
  const sources = (cand?.groundingMetadata?.groundingChunks ?? [])
    .map((c: { web?: { uri?: string; title?: string } }) => c.web)
    .filter((w: { uri?: string } | undefined): w is { uri: string; title?: string } => Boolean(w?.uri))
    .map((w: { uri: string; title?: string }) => ({ url: w.uri, title: w.title ?? w.uri }));
  return { notes, sources, liveSearch: true };
}
