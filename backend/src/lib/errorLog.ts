import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { appErrors } from "../db/schema.js";

/**
 * The same failure, wherever it repeats: ids, numbers and quoted values are blanked out of the message, and only the
 * first frame of our own code is kept from the stack.
 */
export function errorFingerprint(source: string, where: string | null, err: { message: string; stack?: string }) {
  const message = err.message
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<id>")
    .replace(/\b\d+\b/g, "<n>")
    .replace(/(["'`]).*?\1/g, "<v>")
    .slice(0, 300);
  const frame = (err.stack ?? "").split("\n").find((l) => /\/src\//.test(l) && !/node_modules/.test(l)) ?? "";
  return createHash("sha256")
    .update(`${source}|${where ?? ""}|${message}|${frame.replace(/:\d+:\d+\)?$/, "")}`)
    .digest("hex")
    .slice(0, 32);
}

/**
 * Records a server error for the admin page. Never throws: logging must not turn one failure into two.
 * A resolved error that happens again is reopened.
 */
export async function captureError(
  err: unknown,
  ctx: { source: "api" | "worker" | "web"; where?: string | null; userId?: string | null; stack?: string | null },
) {
  try {
    const e = err instanceof Error ? err : new Error(String(err));
    const stack = (ctx.stack ?? e.stack ?? "").slice(0, 8000) || null;
    const fingerprint = errorFingerprint(ctx.source, ctx.where ?? null, { message: e.message, stack: stack ?? undefined });
    await db
      .insert(appErrors)
      .values({
        fingerprint,
        source: ctx.source,
        message: e.message.slice(0, 2000),
        stack,
        where: ctx.where?.slice(0, 300) ?? null,
        lastUserId: ctx.userId ?? null,
      })
      .onConflictDoUpdate({
        target: appErrors.fingerprint,
        set: {
          count: sql`${appErrors.count} + 1`,
          lastSeenAt: new Date(),
          lastUserId: ctx.userId ?? null,
          message: e.message.slice(0, 2000),
          stack,
          resolvedAt: null,
        },
      });
  } catch {
    // The database itself may be the problem; the process log still has the error.
  }
}
