import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import type { ResearchReport } from "../db/schema.js";
import { sha256 } from "../lib/crypto.js";
import { AppError } from "../lib/errors.js";
import { recordUsage, reservePlatformCall } from "./spend.js";
import { safeEmail, safeHttpUrl, truncate } from "../lib/text.js";
import {
  AI_INFO,
  AiHttpError,
  chatComplete,
  geminiWebResearch,
  openaiWebResearch,
  type ChatKey,
  type ResearchNotes,
} from "./aiProviders.js";
import { markKeyInvalid, markKeyUsed, type ResolvedAiKey } from "./userKeys.js";

/** Which AI key to use and whose it is. */
export type AiContext = { key: ResolvedAiKey; userId: string };

const clients = new Map<string, Anthropic>();
function anthropicClient(key: ResolvedAiKey): Anthropic {
  const id = sha256(key.apiKey);
  let c = clients.get(id);
  if (!c) {
    // authToken: null stops the SDK from also sending an ANTHROPIC_AUTH_TOKEN found in the environment.
    c = new Anthropic({ apiKey: key.apiKey, authToken: null, maxRetries: 3 });
    if (clients.size > 500) clients.clear();
    clients.set(id, c);
  }
  return c;
}

const chatKey = (k: ResolvedAiKey): ChatKey => ({ provider: k.provider, apiKey: k.apiKey, model: k.model, baseUrl: k.baseUrl });

/** Thrown when a user's own key is rejected, so the message can tell them to replace it. */
export class AiKeyError extends AppError {
  constructor(message: string) {
    super(400, "ai_key_invalid", message);
  }
}

/**
 * Runs an AI call, recording a rejected or working personal key and turning provider errors into clear messages.
 * Calls on Applora's own key count toward the user's daily cap, and every call is recorded for the admin page.
 */
async function withKey<T>(ctx: AiContext, op: string, run: () => Promise<T>): Promise<T> {
  const label = AI_INFO[ctx.key.provider].label;
  const own = ctx.key.source === "own";
  if (!own) await reservePlatformCall(ctx.userId, "ai");
  try {
    const out = await run();
    if (own) await markKeyUsed(ctx.userId, ctx.key.provider);
    await recordUsage(ctx.userId, "ai", op, own ? "own" : "platform");
    return out;
  } catch (err) {
    await recordUsage(ctx.userId, "ai", op, own ? "own" : "platform", false);
    const auth =
      err instanceof Anthropic.AuthenticationError ||
      err instanceof Anthropic.PermissionDeniedError ||
      (err instanceof AiHttpError && err.isAuth);
    const quota = err instanceof AiHttpError && err.isQuota;
    const rate = err instanceof Anthropic.RateLimitError || (err instanceof AiHttpError && err.isRateLimit);
    if (own && auth) {
      const msg = `${label} rejected your API key. Replace it on the API keys page.`;
      await markKeyInvalid(ctx.userId, ctx.key.provider, msg);
      throw new AiKeyError(msg);
    }
    if (own && quota)
      throw new AppError(
        402,
        "ai_no_credit",
        `Your ${label} account has no credit left. Add credit with ${label}, or switch to another AI key.`,
      );
    if (err instanceof AiHttpError && err.isBusy)
      throw new AppError(
        503,
        "ai_busy",
        `${label} is overloaded right now and didn't answer after several tries. Try again in a few minutes.`,
      );
    if (own && rate) throw new AppError(429, "ai_rate_limited", `Your ${label} account hit its rate limit. Try again in a minute.`);
    throw err;
  }
}

/** Reads a JSON object out of a model reply, tolerating code fences or text around it. */
function extractJson(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text)?.[1];
  const raw = fenced ?? text;
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start === -1 || end <= start) throw new Error("The reply had no JSON object.");
  return JSON.parse(raw.slice(start, end + 1));
}

/** Keys smaller models wrap a correct answer in: {"answer": {...}}, or the schema echoed with the values under "properties". */
const WRAPPERS = ["properties", "answer", "data", "result", "output", "response", "report", "json"];

/** Checks a reply against the schema, and failing that, the object inside a wrapper key. */
export function safeParseLoose<T extends z.ZodType>(schema: T, value: unknown) {
  const first = schema.safeParse(value);
  if (first.success || !value || typeof value !== "object") return first;
  for (const key of WRAPPERS) {
    const inner = (value as Record<string, unknown>)[key];
    if (inner && typeof inner === "object" && !Array.isArray(inner)) {
      const parsed = schema.safeParse(inner);
      if (parsed.success) return parsed;
    }
  }
  return first;
}

/** Fallbacks re-run a declined request on a model Anthropic picks for that refusal category. */
const FALLBACK = { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const };

export class AiRefusalError extends Error {}

type Effort = "low" | "medium" | "high";

async function structured<T extends z.ZodType>(
  ctx: AiContext,
  opts: {
    schema: T;
    system: string;
    prompt: string;
    effort: Effort;
    /** What the call is for, as recorded in usage: research, draft_email, parse_post, assess_posts. */
    op: string;
  },
): Promise<z.infer<T>> {
  return withKey(ctx, opts.op, async () => {
    if (ctx.key.provider === "anthropic") {
      const res = await anthropicClient(ctx.key).beta.messages.parse({
        model: ctx.key.model,
        max_tokens: 16000,
        ...FALLBACK,
        system: opts.system,
        output_config: { effort: opts.effort, format: betaZodOutputFormat(opts.schema) },
        messages: [{ role: "user", content: opts.prompt }],
      });
      if (res.stop_reason === "refusal") throw new AiRefusalError("The AI declined this request.");
      if (res.parsed_output == null) throw new Error(`AI returned no structured output (stop reason: ${res.stop_reason}).`);
      return res.parsed_output as z.infer<T>;
    }

    // Other providers: JSON mode plus the schema in the prompt, checked with zod. One retry on a bad reply.
    const schemaText = JSON.stringify(z.toJSONSchema(opts.schema));
    const system = `${opts.system}\n\nReply with only a JSON object that matches this JSON Schema, with no other text. Fill in the values: don't repeat the schema itself, and don't wrap the object in another key.\n${schemaText}`;
    let prompt = opts.prompt;
    for (let attempt = 0; attempt < 2; attempt++) {
      const text = await chatComplete(chatKey(ctx.key), { system, user: prompt, json: true, maxTokens: 8000 });
      try {
        const parsed = safeParseLoose(opts.schema, extractJson(text));
        if (parsed.success) return parsed.data as z.infer<T>;
        prompt = `${opts.prompt}\n\nYour last reply didn't match the schema: ${parsed.error.issues
          .slice(0, 3)
          .map((i) => `${i.path.join(".")}: ${i.message}`)
          .join("; ")}. Reply again with valid JSON.`;
      } catch (err) {
        prompt = `${opts.prompt}\n\nYour last reply wasn't valid JSON (${err instanceof Error ? err.message : "parse error"}). Reply with only the JSON object.`;
      }
    }
    throw new Error(`${AI_INFO[ctx.key.provider].label} didn't return the expected JSON.`);
  });
}

// ---------------------------------------------------------------- company research

const ReportSchema = z.object({
  summary: z.string().describe("Two or three sentences a job seeker should read first."),
  whatTheyDo: z.string(),
  sizeAndStage: z.string().describe("Headcount, funding or public status, founding year, offices. Say 'Unknown' if not found."),
  recentNews: z.array(z.string()).describe("Up to 5 dated items from the last 12 months."),
  cultureAndReviews: z.string(),
  salaryInsights: z.string().describe("Pay for this role at this company or comparable companies, with currency."),
  interviewProcess: z.string(),
  redFlags: z.array(z.string()).describe("Layoffs, lawsuits, poor reviews, scam signals. Empty if none found."),
  strengths: z.array(z.string()),
  recommendation: z.enum(["strong_apply", "apply", "consider", "avoid"]),
  recommendationReason: z.string(),
  tailoringTips: z.array(z.string()).describe("3 to 5 concrete ways to tailor the CV and email for this company."),
});

export type ResearchInput = {
  company: string;
  jobTitle: string;
  jobLocation: string | null;
  jobDescription: string;
  resumeText: string | null;
};

export async function researchCompany(
  input: ResearchInput,
  ctx: AiContext,
): Promise<{
  report: ResearchReport;
  sources: { title: string; url: string }[];
  model: string;
}> {
  const prompt = `Research the company "${input.company}" for a job seeker who is considering applying for the role "${input.jobTitle}"${
    input.jobLocation ? ` in ${input.jobLocation}` : ""
  }.

Find: what the company does, size and funding or listing status, news from the last 12 months, employee reviews and culture, pay for this kind of role, the interview process, and any red flags such as layoffs, lawsuits or signs the posting is a scam. Prefer the company's own site, reputable news, Glassdoor, Levels.fyi, LinkedIn and Crunchbase. Note the date of each news item. If you cannot find something, say so plainly instead of guessing.

Then judge how well the candidate fits this role and company, and give concrete tailoring advice.

<job_description>
${truncate(input.jobDescription, 6000)}
</job_description>

<candidate_cv>
${input.resumeText ? truncate(input.resumeText, 8000) : "No CV uploaded."}
</candidate_cv>

Write your findings as detailed notes with a section per topic.`;

  const system =
    "You are a careful company analyst helping job seekers. Report only what your sources support, and separate facts from judgement.";
  const research = await withKey(ctx, "research", () => researchNotes(ctx.key, system, prompt));
  if (!research.notes.trim()) throw new Error("Research returned no findings.");
  const notes = research.liveSearch
    ? research.notes
    : `${research.notes}\n\n(These notes come from the model's own knowledge without a live web search, so recent events may be missing.)`;

  const report = await structured(ctx, {
    op: "research",
    schema: ReportSchema,
    effort: "low",
    system: "You turn research notes into a structured company report. Use only facts in the notes.",
    prompt: `Company: ${input.company}\nRole: ${input.jobTitle}\n\n<notes>\n${notes}\n</notes>`,
  });
  return {
    report: { ...report, liveSearch: research.liveSearch },
    sources: research.sources.slice(0, 20),
    model: `${AI_INFO[ctx.key.provider].label}: ${ctx.key.model}`,
  };
}

/** Gathers research notes: Claude, OpenAI and Gemini search the web; other providers use their own knowledge. */
async function researchNotes(key: ResolvedAiKey, system: string, prompt: string): Promise<ResearchNotes> {
  if (key.provider === "anthropic") {
    const client = anthropicClient(key);
    const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: prompt }];
    const sources = new Map<string, string>();
    let notes = "";
    // Server-side web search can pause long turns. Resume by sending the paused turn back.
    for (let i = 0; i < 5; i++) {
      const msg = await client.beta.messages
        .stream({
          model: key.model,
          max_tokens: 32000,
          ...FALLBACK,
          output_config: { effort: "high" },
          system,
          tools: [{ type: "web_search_20260209", name: "web_search", max_uses: 8 }],
          messages,
        })
        .finalMessage();
      if (msg.stop_reason === "refusal") throw new AiRefusalError("The AI declined to research this company.");
      for (const block of msg.content) {
        if (block.type === "text") notes += block.text;
        if (block.type === "web_search_tool_result" && Array.isArray(block.content)) {
          for (const r of block.content) if (r.type === "web_search_result") sources.set(r.url, r.title);
        }
      }
      if (msg.stop_reason !== "pause_turn") break;
      messages.push({ role: "assistant", content: msg.content });
    }
    return { notes, sources: [...sources].map(([url, title]) => ({ url, title })), liveSearch: true };
  }
  if (key.provider === "openai") return openaiWebResearch(chatKey(key), system, prompt);
  if (key.provider === "gemini") return geminiWebResearch(chatKey(key), system, prompt);
  const notes = await chatComplete(chatKey(key), { system, user: prompt, json: false, maxTokens: 6000 });
  return { notes, sources: [], liveSearch: false };
}

// ---------------------------------------------------------------- application email

const EmailSchema = z.object({
  subject: z.string().describe("Under 90 characters, includes the role title."),
  body: z.string().describe("Plain text email body, 120 to 220 words, ending with the sign-off and the candidate's name."),
});

export type EmailInput = {
  candidateName: string;
  candidateEmail: string;
  jobTitle: string;
  company: string;
  jobDescription: string;
  resumeText: string;
};

export async function draftApplicationEmail(input: EmailInput, ctx: AiContext) {
  return structured(ctx, {
    op: "draft_email",
    schema: EmailSchema,
    effort: "low",
    system:
      "You write short, specific job application emails in the candidate's voice. Use only facts from the CV; never invent experience, numbers or employers. No placeholders like [Company]. Plain text, no markdown. Mention that the CV is attached.",
    prompt: `Candidate: ${input.candidateName} <${input.candidateEmail}>
Role: ${input.jobTitle} at ${input.company}

<job_description>
${truncate(input.jobDescription, 5000)}
</job_description>

<cv>
${truncate(input.resumeText || "No CV text available.", 7000)}
</cv>`,
  });
}

/** Used when AI is off or the plan doesn't include AI emails. */
export function templateEmail(input: EmailInput & { highlights?: string[] }) {
  const skills = input.highlights?.length
    ? ` My background in ${input.highlights.slice(0, 3).join(", ")} lines up closely with what you describe.`
    : "";
  return {
    subject: `Application for ${input.jobTitle} – ${input.candidateName}`,
    body: `Dear ${input.company} hiring team,

I'm writing to apply for the ${input.jobTitle} position.${skills}

I've attached my CV with more detail on my experience. I'd welcome the chance to talk about how I can help your team.

Thank you for your time and consideration.

Best regards,
${input.candidateName}
${input.candidateEmail}`,
  };
}

// ---------------------------------------------------------------- import a pasted post

const PostSchema = z.object({
  isJobPost: z.boolean().describe("False if the text is not a hiring post."),
  title: z.string(),
  company: z.string().describe("Company or page name. 'Unknown' if not stated."),
  location: z.string().nullable(),
  remote: z.boolean(),
  description: z.string().describe("The full requirements and details, cleaned of emojis and hashtags."),
  applyEmail: z.string().nullable(),
  applyUrl: z.string().nullable(),
  salaryText: z.string().nullable().describe("Salary exactly as written, with currency and period."),
  deadline: z.string().nullish().describe("Last day to apply as YYYY-MM-DD, or null if not stated."),
});

export async function parseJobPost(text: string, sourceUrl: string | null, ctx: AiContext) {
  return structured(ctx, {
    op: "parse_post",
    schema: PostSchema,
    effort: "low",
    system:
      "You extract job details from social media hiring posts (Facebook, Instagram, LinkedIn, X, WhatsApp). Copy facts exactly; don't invent any.",
    prompt: `${sourceUrl ? `Post URL: ${sourceUrl}\n\n` : ""}<post>\n${truncate(text, 12000)}\n</post>`,
  });
}

// ---------------------------------------------------------------- check social posts

const AssessSchema = z.object({
  results: z.array(
    z.object({
      index: z.number().int().describe("The post's number from the list."),
      isHiringPost: z.boolean().describe("True only if the post offers a specific job opening."),
      scamRisk: z
        .boolean()
        .describe("True if it asks applicants for money, a fee, deposits or bank details, or looks like a pyramid scheme."),
      matchedRole: z.number().int().nullish().describe("Number of the candidate's role this job fits, or null if none fits."),
      title: z.string().describe("Job title as written, or a short title if none is written."),
      company: z.string().describe("Employer name, or 'Unknown'."),
      location: z.string().nullish(),
      remote: z.boolean(),
      salaryText: z.string().nullish().describe("Pay exactly as written, with currency and period."),
      applyEmail: z.string().nullish(),
      applyUrl: z.string().nullish(),
      deadline: z
        .string()
        .nullish()
        .describe("Last day to apply as YYYY-MM-DD. Resolve relative dates against the post date. Null if not stated."),
      reason: z.string().describe("One short sentence explaining the verdict, for the candidate."),
    }),
  ),
});
export type PostAssessment = Omit<
  z.infer<typeof AssessSchema>["results"][number],
  "location" | "salaryText" | "applyEmail" | "applyUrl" | "deadline" | "matchedRole"
> & {
  location: string | null;
  salaryText: string | null;
  applyEmail: string | null;
  applyUrl: string | null;
  deadline: string | null;
  matchedRole: number | null;
};

export async function assessHiringPosts(
  ctx: AiContext,
  roles: { title: string; keywords: string[]; location: string | null; remoteOnly: boolean }[],
  posts: { text: string; postedAt: Date | null; sourceName: string | null }[],
): Promise<PostAssessment[]> {
  const today = new Date().toISOString().slice(0, 10);
  const roleList = roles
    .map(
      (r, i) =>
        `${i + 1}. ${r.title}${r.keywords.length ? ` (skills: ${r.keywords.join(", ")})` : ""}${r.remoteOnly ? ", remote only" : r.location ? `, in ${r.location}` : ""}`,
    )
    .join("\n");
  const postList = posts
    .map(
      (p, i) =>
        `<post number="${i + 1}" posted="${p.postedAt?.toISOString().slice(0, 10) ?? "unknown"}" source="${(p.sourceName ?? "Facebook").replace(/"/g, "'")}">\n${truncate(p.text, 3000)}\n</post>`,
    )
    .join("\n\n");
  const out = await structured(ctx, {
    op: "assess_posts",
    schema: AssessSchema,
    effort: "low",
    system:
      "You screen social media posts for a job seeker. Decide whether each post is a genuine job opening, whether it fits one of their roles, and whether it is a scam. Copy facts exactly from the post; never invent pay, contacts or dates. Return one result per post.",
    prompt: `Today is ${today}.\n\nThe candidate's roles:\n${roleList}\n\nPosts:\n\n${postList}`,
  });
  // Map back by number; posts the model skipped count as not assessed.
  return posts
    .map((_, i) => {
      const r = out.results.find((x) => x.index === i + 1);
      return (
        r ?? {
          index: i + 1,
          isHiringPost: false,
          scamRisk: false,
          matchedRole: null,
          title: "",
          company: "Unknown",
          location: null,
          remote: false,
          salaryText: null,
          applyEmail: null,
          applyUrl: null,
          deadline: null,
          reason: "The AI didn't return a result for this post.",
        }
      );
    })
    .map((r) => ({
      ...r,
      location: r.location ?? null,
      salaryText: r.salaryText ?? null,
      // AI output is untrusted: only a well-formed address or http(s) link gets through.
      applyEmail: safeEmail(r.applyEmail),
      applyUrl: safeHttpUrl(r.applyUrl),
      deadline: r.deadline ?? null,
      matchedRole: r.matchedRole != null && r.matchedRole >= 1 && r.matchedRole <= roles.length ? r.matchedRole - 1 : null,
    }));
}
