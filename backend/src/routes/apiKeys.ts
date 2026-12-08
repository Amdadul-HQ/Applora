import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { db } from "../db/index.js";
import { users } from "../db/schema.js";
import { requireAuth, requireVerified } from "../lib/auth.js";
import { badRequest, notFound } from "../lib/errors.js";
import { parse } from "../lib/validate.js";
import { isAiProvider } from "../services/aiProviders.js";
import {
  isKeyProvider,
  KEY_INFO,
  KEY_PROVIDERS,
  listUserKeys,
  publicAccess,
  removeUserKey,
  resolveAccess,
  saveUserKey,
  setAiProvider,
  setKeyModel,
  type KeyProvider,
} from "../services/userKeys.js";
import { eq } from "drizzle-orm";

const providerParam = (p: string): KeyProvider => {
  if (!isKeyProvider(p)) throw notFound("Key type");
  return p;
};

export const apiKeyRoutes: FastifyPluginAsync = async (app) => {
  requireAuth(app);

  /** Saved keys show only their last 4 characters. */
  app.get("/api/keys", async (req) => {
    const [saved, access, [u]] = await Promise.all([
      listUserKeys(req.user!.id),
      resolveAccess(req.user!),
      db.select({ aiProvider: users.aiProvider }).from(users).where(eq(users.id, req.user!.id)),
    ]);
    return {
      providers: KEY_PROVIDERS.map((p) => ({ id: p, ...KEY_INFO[p], saved: saved.find((s) => s.provider === p) ?? null })),
      aiProvider: u?.aiProvider ?? null,
      access: publicAccess(access),
    };
  });

  app.put<{ Params: { provider: string } }>(
    "/api/keys/:provider",
    { config: { rateLimit: { max: 20, timeWindow: "10 minutes" } } },
    async (req) => {
      // A key, and for custom AI an address, decides where this account's CVs are sent, so it needs a confirmed email.
      requireVerified(req.user!);
      const provider = providerParam(req.params.provider);
      const body = parse(
        z.object({
          apiKey: z.string().trim().min(8, "That key looks too short.").max(400),
          appId: z.string().trim().max(100).optional(),
          baseUrl: z.string().trim().max(300).optional(),
          model: z.string().trim().max(150).optional(),
        }),
        req.body,
      );
      const result = await saveUserKey(req.user!.id, provider, body);
      return { ok: true, note: result.note ?? null, access: publicAccess(await resolveAccess({ ...req.user!, aiProvider: undefined })) };
    },
  );

  app.patch<{ Params: { provider: string } }>("/api/keys/:provider", async (req) => {
    const provider = providerParam(req.params.provider);
    if (!isAiProvider(provider)) throw badRequest("Only AI keys have a model.");
    const body = parse(z.object({ model: z.string().trim().min(1).max(150) }), req.body);
    await setKeyModel(req.user!.id, provider, body.model);
    return { ok: true, access: publicAccess(await resolveAccess({ ...req.user!, aiProvider: undefined })) };
  });

  /** Picks which saved AI key Applora uses when there are several. */
  app.put("/api/ai-provider", async (req) => {
    const body = parse(z.object({ provider: z.string() }), req.body);
    if (!isAiProvider(body.provider)) throw badRequest("That isn't an AI provider.");
    await setAiProvider(req.user!.id, body.provider);
    return { ok: true, access: publicAccess(await resolveAccess({ ...req.user!, aiProvider: undefined })) };
  });

  app.delete<{ Params: { provider: string } }>("/api/keys/:provider", async (req) => {
    await removeUserKey(req.user!.id, providerParam(req.params.provider));
    return { ok: true, access: publicAccess(await resolveAccess({ ...req.user!, aiProvider: undefined })) };
  });
};
