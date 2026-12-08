import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { db, pool } from "../src/db/index.js";
import { companyResearch } from "../src/db/schema.js";
import { redis } from "../src/queues.js";
import { AiHttpError, checkAiKey, pickDefaultModel } from "../src/services/aiProviders.js";
import { runResearch } from "../src/services/research.js";

/** A stand-in OpenAI-compatible server: lists models and answers chats, like Together, vLLM or Ollama would. */
const GOOD_KEY = "mock-good-key-123456";
let server: Server;
let baseUrl: string;
const seen: { model?: string; json?: boolean }[] = [];

function reply(system: string, user: string, json: boolean) {
  if (!json) return "Acme is a payments company founded in 2015 with about 300 staff. Reviews mention good managers.";
  if (system.includes('"subject"'))
    return JSON.stringify({
      subject: "Application for Frontend Developer at Acme",
      body: `Dear Acme team,\n\nI'm applying with my React experience. My CV is attached.\n\nBest regards,\nMock Tester`,
    });
  if (system.includes('"isJobPost"'))
    return JSON.stringify({
      isJobPost: true,
      title: "Frontend Developer",
      company: "Acme",
      location: "Dhaka",
      remote: false,
      description: user.slice(0, 200),
      applyEmail: "jobs@acme.test",
      applyUrl: null,
      salaryText: "60,000 BDT a month",
    });
  if (system.includes('"recommendation"'))
    // First reply wraps the JSON in a code fence, as some models do.
    return (
      "```json\n" +
      JSON.stringify({
        summary: "Acme is a stable payments company.",
        whatTheyDo: "Payments software.",
        sizeAndStage: "About 300 staff.",
        recentNews: [],
        cultureAndReviews: "Good managers.",
        salaryInsights: "Unknown.",
        interviewProcess: "Unknown.",
        redFlags: [],
        strengths: ["Stable"],
        recommendation: "apply",
        recommendationReason: "Your React work fits.",
        tailoringTips: ["Lead with React projects."],
      }) +
      "\n```"
    );
  return "{}";
}

beforeAll(async () => {
  server = createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.headers.authorization !== `Bearer ${GOOD_KEY}`) return send(401, { error: { message: "Invalid API key" } });
    if (req.method === "GET" && req.url === "/v1/models")
      return send(200, { data: [{ id: "text-embedding-3" }, { id: "mock-chat-1" }, { id: "mock-chat-2" }] });
    if (req.method === "POST" && req.url === "/v1/chat/completions") {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const body = JSON.parse(raw);
        seen.push({ model: body.model, json: Boolean(body.response_format) });
        const system = body.messages.find((m: { role: string }) => m.role === "system")?.content ?? "";
        const user = body.messages.find((m: { role: string }) => m.role === "user")?.content ?? "";
        send(200, { choices: [{ message: { role: "assistant", content: reply(system, user, Boolean(body.response_format)) } }] });
      });
      return;
    }
    send(404, { error: "not found" });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe("default model choice", () => {
  it("picks the newest flagship chat model the key can reach", () => {
    expect(pickDefaultModel("openai", ["gpt-4o", "gpt-5.5", "gpt-5.5-mini", "gpt-6-astra", "gpt-6-astra-mini"])).toBe("gpt-6-astra");
    expect(pickDefaultModel("openai", ["gpt-4o", "gpt-4.1", "gpt-5.5", "gpt-5.5-mini"])).toBe("gpt-5.5");
    expect(pickDefaultModel("gemini", ["gemini-2.5-flash", "gemini-3.8-flash", "gemini-3.1-pro-preview", "gemini-2.5-pro"])).toBe(
      "gemini-2.5-pro",
    );
    expect(pickDefaultModel("glm", ["glm-4.6", "glm-5.3", "glm-5.1", "glm-4.5-flash"])).toBe("glm-5.3");
    expect(pickDefaultModel("deepseek", ["deepseek-reasoner", "deepseek-chat"])).toBe("deepseek-chat");
    expect(pickDefaultModel("xai", ["grok-4", "grok-4-mini", "grok-5", "grok-image"])).toBe("grok-5");
  });
});

describe("provider errors", () => {
  it("recognises rejected keys, empty balances and rate limits", () => {
    expect(new AiHttpError("xai", 400, '{"error":"Incorrect API key provided."}').isAuth).toBe(true);
    expect(new AiHttpError("gemini", 400, '{"error":{"status":"INVALID_ARGUMENT","details":[{"reason":"API_KEY_INVALID"}]}}').isAuth).toBe(
      true,
    );
    expect(new AiHttpError("deepseek", 402, '{"error":{"message":"Insufficient Balance"}}').isQuota).toBe(true);
    expect(new AiHttpError("openai", 429, '{"error":{"message":"You exceeded your current quota"}}').isQuota).toBe(true);
    expect(new AiHttpError("openai", 429, '{"error":{"message":"Rate limit reached"}}').isRateLimit).toBe(true);
  });
});

describe("key check against a real server", () => {
  it("accepts a working key, lists chat models and keeps the chosen model", async () => {
    const r = await checkAiKey("custom", { apiKey: GOOD_KEY, baseUrl, model: "mock-chat-1" });
    expect(r).toMatchObject({ ok: true, baseUrl, model: "mock-chat-1" });
    if (r.ok) expect(r.models).not.toContain("text-embedding-3");
  });
  it("rejects a bad key", async () => {
    const r = await checkAiKey("custom", { apiKey: "mock-bad-key-0000", baseUrl, model: "mock-chat-1" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("rejected this key");
  });
  it("needs an address and a model for custom servers", async () => {
    expect((await checkAiKey("custom", { apiKey: GOOD_KEY, baseUrl: "not a url" })).ok).toBe(false);
    expect((await checkAiKey("custom", { apiKey: GOOD_KEY, baseUrl })).ok).toBe(false);
  });
});

describe("Applora features on a non-Claude provider", () => {
  let app: FastifyInstance;
  let cookie: string;
  let userJobId: string;
  const H = { "x-requested-with": "Applora" };
  const call = (method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: unknown) =>
    app.inject({ method, url, headers: { ...H, cookie }, payload: payload as never });

  beforeAll(async () => {
    await redis.flushdb();
    app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      headers: H,
      payload: { name: "Mock Tester", email: "multi-ai@test.dev", password: "correct-horse-42" },
    });
    cookie = `ap_session=${res.cookies.find((c) => c.name === "ap_session")!.value}`;
    await pool.query("update users set email_verified_at = now() where email = $1", ["multi-ai@test.dev"]); // tests skip the emailed link
    const roleId = (await call("POST", "/api/roles", { title: "Frontend Developer" })).json().role.id;
    userJobId = (
      await call("POST", "/api/jobs/import", {
        roleId,
        title: "Frontend Developer",
        company: "Acme",
        description: "React. Email jobs@acme.test",
      })
    ).json().id;
    const form = Buffer.from(
      `--b\r\nContent-Disposition: form-data; name="file"; filename="cv.txt"\r\nContent-Type: text/plain\r\n\r\nReact developer.\r\n--b--\r\n`,
    );
    await app.inject({
      method: "POST",
      url: "/api/resumes",
      headers: { ...H, cookie, "content-type": "multipart/form-data; boundary=b" },
      payload: form,
    });
    await call("POST", "/api/mail-accounts/demo");
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
    redis.disconnect();
  });

  it("saves the key after a live check and makes it the active AI", async () => {
    const res = await call("PUT", "/api/keys/custom", { apiKey: GOOD_KEY, baseUrl, model: "mock-chat-2" });
    expect(res.statusCode).toBe(200);
    expect(res.json().access.ai).toMatchObject({
      enabled: true,
      source: "own",
      provider: "custom",
      model: "mock-chat-2",
      liveSearch: false,
    });
  });

  it("switches the model", async () => {
    expect((await call("PATCH", "/api/keys/custom", { model: "mock-chat-1" })).json().access.ai.model).toBe("mock-chat-1");
  });

  it("won't switch to a provider without a saved key", async () => {
    expect((await call("PUT", "/api/ai-provider", { provider: "openai" })).statusCode).toBe(400);
  });

  it("writes the application email with that provider", async () => {
    const res = await call("POST", "/api/applications", { userJobId });
    expect(res.statusCode).toBe(201);
    expect(res.json().application.subject).toBe("Application for Frontend Developer at Acme");
    expect(seen.at(-1)).toEqual({ model: "mock-chat-1", json: true });
  });

  it("reads a pasted post with that provider", async () => {
    const res = (
      await call("POST", "/api/jobs/import/parse", {
        text: "We're hiring a Frontend Developer at Acme, 60,000 BDT a month. CV to jobs@acme.test",
      })
    ).json();
    expect(res.ai).toBe(true);
    expect(res.job.salaryText).toBe("60,000 BDT a month");
  });

  it("researches the company and labels it as not live-searched", async () => {
    const res = await call("POST", `/api/jobs/${userJobId}/research`, {});
    expect(res.statusCode).toBe(202);
    await runResearch(res.json().research.id, true);
    const [r] = await db.select().from(companyResearch).where(eq(companyResearch.id, res.json().research.id));
    expect(r!.status).toBe("ready");
    expect(r!.report).toMatchObject({ recommendation: "apply", liveSearch: false });
    expect(r!.model).toBe("Other (OpenAI-compatible): mock-chat-1");
  });
});
