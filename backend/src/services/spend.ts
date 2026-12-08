import { config } from "../config.js";
import { db } from "../db/index.js";
import { usageEvents } from "../db/schema.js";
import { AppError } from "../lib/errors.js";
import { redis } from "../queues.js";

export type SpendKind = "ai" | "search";

const CAP: Record<SpendKind, () => number> = {
  ai: () => config.PLATFORM_AI_CALLS_PER_DAY,
  search: () => config.PLATFORM_SEARCH_CALLS_PER_DAY,
};
const day = () => new Date().toISOString().slice(0, 10);
const counterKey = (kind: SpendKind, userId: string) => `spend:${kind}:${userId}:${day()}`;

export class SpendCapError extends AppError {
  constructor(kind: SpendKind) {
    super(
      429,
      "daily_cap",
      kind === "ai"
        ? "You've reached today's limit for AI on Applora's key. It resets at midnight UTC, or add your own AI key on the API keys page to keep going."
        : "You've reached today's limit for job searches on Applora's keys. It resets at midnight UTC, or add your own search key on the API keys page.",
    );
  }
}

/**
 * Reserves one call on Applora's own key for this user today, or throws SpendCapError when the daily cap is used up.
 * The counter is atomic in Redis, so parallel requests can't overshoot. Calls on a user's own key are never capped.
 */
export async function reservePlatformCall(userId: string, kind: SpendKind) {
  const cap = CAP[kind]();
  const key = counterKey(kind, userId);
  const used = await redis.incr(key);
  if (used === 1) await redis.expire(key, 2 * 86_400);
  if (used > cap) {
    await redis.decr(key);
    throw new SpendCapError(kind);
  }
}

/** How many platform calls this user has left today. */
export async function platformCallsLeft(userId: string, kind: SpendKind) {
  return Math.max(0, CAP[kind]() - (Number(await redis.get(counterKey(kind, userId))) || 0));
}

/** Records one paid API call. Best effort: a failed write never breaks the feature that made the call. */
export async function recordUsage(userId: string, kind: SpendKind, operation: string, keySource: "platform" | "own", ok = true) {
  await db
    .insert(usageEvents)
    .values({ userId, kind, operation, keySource, ok })
    .catch(() => undefined);
}
