import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { db } from "../db/index.js";
import { jobRoles, resumeRoles, resumes } from "../db/schema.js";
import { requireAuth } from "../lib/auth.js";
import { badRequest, notFound } from "../lib/errors.js";
import { extractResumeText, RESUME_TYPES, sniffMime } from "../lib/resumeText.js";
import { storage } from "../lib/storage.js";
import { parse } from "../lib/validate.js";
import { rescoreRole } from "../services/search/index.js";
import { assertCanAdd, withUserLock } from "../services/usage.js";

export const resumeRoutes: FastifyPluginAsync = async (app) => {
  requireAuth(app);

  const own = async (userId: string, id: string) => {
    const [r] = await db
      .select()
      .from(resumes)
      .where(and(eq(resumes.id, id), eq(resumes.userId, userId)));
    if (!r) throw notFound("CV");
    return r;
  };

  async function linkRoles(userId: string, resumeId: string, roleIds: string[]) {
    await db.delete(resumeRoles).where(eq(resumeRoles.resumeId, resumeId));
    if (!roleIds.length) return;
    const valid = await db
      .select()
      .from(jobRoles)
      .where(and(eq(jobRoles.userId, userId), inArray(jobRoles.id, roleIds)));
    if (valid.length) await db.insert(resumeRoles).values(valid.map((r) => ({ resumeId, roleId: r.id })));
    for (const role of valid) await rescoreRole(role);
  }

  app.get("/api/resumes", async (req) => {
    const list = await db.select().from(resumes).where(eq(resumes.userId, req.user!.id)).orderBy(desc(resumes.createdAt));
    const links = list.length
      ? await db
          .select()
          .from(resumeRoles)
          .where(
            inArray(
              resumeRoles.resumeId,
              list.map((r) => r.id),
            ),
          )
      : [];
    return {
      items: list.map(({ textContent, storageKey, ...r }) => ({
        ...r,
        words: textContent.split(/\s+/).filter(Boolean).length,
        preview: textContent.slice(0, 400),
        roleIds: links.filter((l) => l.resumeId === r.id).map((l) => l.roleId),
      })),
    };
  });

  app.post("/api/resumes", async (req, reply) => {
    await assertCanAdd(req.user!, "resumes");
    let file: { buffer: Buffer; filename: string; mimetype: string } | null = null;
    const fields: Record<string, string> = {};
    for await (const part of req.parts()) {
      if (part.type === "file") {
        file = { buffer: await part.toBuffer(), filename: part.filename, mimetype: part.mimetype };
      } else {
        fields[part.fieldname] = String(part.value);
      }
    }
    if (!file) throw badRequest("Choose a PDF, DOCX or TXT file.");
    const mime = sniffMime(file.buffer, file.mimetype);
    if (!mime || !RESUME_TYPES[mime]) throw badRequest("Only PDF, DOCX and TXT files are supported.");
    const label = parse(z.string().trim().min(1).max(80), fields.label || file.filename.replace(/\.[^.]+$/, ""));
    let rawRoleIds: unknown = [];
    try {
      rawRoleIds = fields.roleIds ? JSON.parse(fields.roleIds) : [];
    } catch {
      throw badRequest("The role list isn't valid.");
    }
    const roleIds = parse(z.array(z.string().uuid()).max(20), rawRoleIds);

    const text = await extractResumeText(file.buffer, mime).catch(() => "");
    const id = randomUUID();
    const ext = RESUME_TYPES[mime];
    const key = `resumes/${req.user!.id}/${id}.${ext}`;
    await storage.put(key, file.buffer, mime);

    const safeName = file.filename.replace(/[^\w.\- ]+/g, "_").slice(0, 120) || `cv.${ext}`;
    // Check the limit again under a lock: the check above ran before a possibly slow upload.
    const resume = await withUserLock(req.user!.id, "resumes", async () => {
      try {
        await assertCanAdd(req.user!, "resumes");
      } catch (err) {
        await storage.delete(key).catch(() => undefined);
        throw err;
      }
      const [count] = await db.select({ id: resumes.id }).from(resumes).where(eq(resumes.userId, req.user!.id)).limit(1);
      const [created] = await db
        .insert(resumes)
        .values({
          id,
          userId: req.user!.id,
          label,
          fileName: safeName,
          mimeType: mime,
          sizeBytes: file.buffer.length,
          storageKey: key,
          textContent: text,
          isDefault: !count,
        })
        .returning();
      return created;
    });
    await linkRoles(req.user!.id, id, roleIds);
    return reply.status(201).send({
      resume: { ...resume, textContent: undefined, storageKey: undefined, roleIds },
      warning: text ? null : "We couldn't read text from this file, so job matching won't use it. A text-based PDF works best.",
    });
  });

  app.patch<{ Params: { id: string } }>("/api/resumes/:id", async (req) => {
    await own(req.user!.id, req.params.id);
    const body = parse(
      z.object({
        label: z.string().trim().min(1).max(80).optional(),
        isDefault: z.literal(true).optional(),
        roleIds: z.array(z.string().uuid()).max(20).optional(),
      }),
      req.body,
    );
    if (body.isDefault) await db.update(resumes).set({ isDefault: false }).where(eq(resumes.userId, req.user!.id));
    if (body.label || body.isDefault) {
      await db
        .update(resumes)
        .set({ ...(body.label ? { label: body.label } : {}), ...(body.isDefault ? { isDefault: true } : {}) })
        .where(eq(resumes.id, req.params.id));
    }
    if (body.roleIds) await linkRoles(req.user!.id, req.params.id, body.roleIds);
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>("/api/resumes/:id", async (req) => {
    const r = await own(req.user!.id, req.params.id);
    await db.delete(resumes).where(eq(resumes.id, r.id));
    await storage.delete(r.storageKey).catch(() => undefined);
    if (r.isDefault) {
      const [next] = await db.select().from(resumes).where(eq(resumes.userId, req.user!.id)).limit(1);
      if (next) await db.update(resumes).set({ isDefault: true }).where(eq(resumes.id, next.id));
    }
    return { ok: true };
  });

  app.get<{ Params: { id: string } }>("/api/resumes/:id/file", async (req, reply) => {
    const r = await own(req.user!.id, req.params.id);
    const data = await storage.get(r.storageKey);
    return reply
      .header("Content-Type", r.mimeType)
      .header("Content-Disposition", `inline; filename="${r.fileName.replace(/"/g, "")}"`)
      .header("Cache-Control", "private, no-store")
      .send(data);
  });
};
