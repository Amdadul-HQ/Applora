import { and, desc, eq } from "drizzle-orm";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { db } from "../db/index.js";
import { companyResearch } from "../db/schema.js";
import { requireAuth } from "../lib/auth.js";
import { notFound } from "../lib/errors.js";
import { parse } from "../lib/validate.js";
import { requestResearch } from "../services/research.js";

export const researchRoutes: FastifyPluginAsync = async (app) => {
  requireAuth(app);

  app.post<{ Params: { id: string } }>("/api/jobs/:id/research", async (req, reply) => {
    const body = parse(z.object({ force: z.boolean().default(false) }), req.body ?? {});
    const result = await requestResearch(req.user!, req.params.id, body.force);
    return reply.status(result.cached ? 200 : 202).send(result);
  });

  app.get("/api/research", async (req) => {
    const items = await db
      .select({
        id: companyResearch.id,
        companyName: companyResearch.companyName,
        status: companyResearch.status,
        recommendation: companyResearch.report,
        createdAt: companyResearch.createdAt,
        jobId: companyResearch.jobId,
      })
      .from(companyResearch)
      .where(eq(companyResearch.userId, req.user!.id))
      .orderBy(desc(companyResearch.createdAt))
      .limit(100);
    return {
      items: items.map((i) => ({ ...i, recommendation: i.recommendation?.recommendation ?? null })),
    };
  });

  app.get<{ Params: { id: string } }>("/api/research/:id", async (req) => {
    const [r] = await db
      .select()
      .from(companyResearch)
      .where(and(eq(companyResearch.id, req.params.id), eq(companyResearch.userId, req.user!.id)));
    if (!r) throw notFound("Research");
    return { research: r };
  });
};
