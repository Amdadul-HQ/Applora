import "dotenv/config";
import { z } from "zod";

const optional = z
  .string()
  .optional()
  .transform((v) => (v && v.trim() !== "" ? v.trim() : undefined));

const schema = z.object({
  /** Defaults to production, so a server started without it gets the safe behaviour. Local setups set development in .env. */
  NODE_ENV: z.enum(["development", "test", "production"]).default("production"),
  /** Lets user-supplied servers (custom AI address, SMTP host) be on a private network. Only for self-hosting next to a local model. */
  ALLOW_PRIVATE_NETWORK: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
  /**
   * Reverse proxies in front of the API that add the client address to X-Forwarded-For, counted from the API.
   * 1 = only the Next.js web app (the default). Add 1 for each load balancer in front of it. 0 = the API is reached directly.
   */
  TRUSTED_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(1),
  /** Not PORT: hosting tools often set PORT for the web app on the same machine. */
  API_PORT: z.coerce.number().int().default(4000),
  HOST: z.string().default("0.0.0.0"),
  LOG_LEVEL: z.string().default("info"),
  /** Public URL of the web app. The browser reaches the API through it at /api. */
  APP_URL: z.string().url().default("http://localhost:3000"),
  DATABASE_URL: z.string().default("postgres://applora:applora@localhost:5432/applora"),
  REDIS_URL: z.string().default("redis://localhost:6379"),
  /** 32 bytes, base64. Encrypts OAuth tokens and SMTP passwords at rest. */
  ENCRYPTION_KEY: z.string().min(40, "ENCRYPTION_KEY must be 32 random bytes in base64"),

  STORAGE_DRIVER: z.enum(["local", "s3"]).default("local"),
  STORAGE_DIR: z.string().default("./storage"),
  S3_BUCKET: optional,
  S3_REGION: optional,
  S3_ENDPOINT: optional,

  ANTHROPIC_API_KEY: optional,
  ANTHROPIC_MODEL: z.string().default("claude-opus-5-5"),

  SERPAPI_KEY: optional,
  JSEARCH_API_KEY: optional,
  ADZUNA_APP_ID: optional,
  ADZUNA_APP_KEY: optional,
  X_BEARER_TOKEN: optional,
  /** Google web search through Serper.dev, for hiring posts. Takes over from SerpApi for that search when set. */
  SERPER_API_KEY: optional,

  GOOGLE_CLIENT_ID: optional,
  GOOGLE_CLIENT_SECRET: optional,
  MICROSOFT_CLIENT_ID: optional,
  MICROSOFT_CLIENT_SECRET: optional,
  LINKEDIN_CLIENT_ID: optional,
  LINKEDIN_CLIENT_SECRET: optional,
  X_CLIENT_ID: optional,
  X_CLIENT_SECRET: optional,

  /** Facebook app for reading public Pages. Needs Meta's "Page Public Content Access" approval to read Pages you don't manage. */
  FACEBOOK_APP_ID: optional,
  FACEBOOK_APP_SECRET: optional,
  FACEBOOK_GRAPH_VERSION: z.string().default("v26.0"),

  /** Forwarded Facebook group emails arrive at USER+token@DOMAIN through an inbound mail service (Postmark, Mailgun, Cloudflare). */
  INBOUND_EMAIL_DOMAIN: optional,
  INBOUND_EMAIL_USER: z.string().default("jobs"),
  INBOUND_WEBHOOK_SECRET: optional,

  STRIPE_SECRET_KEY: optional,
  STRIPE_WEBHOOK_SECRET: optional,
  STRIPE_PRO_PRICE_ID: optional,

  /** Applora's own mail server for account emails such as password resets. Example: smtps://user:pass@smtp.postmarkapp.com:465 */
  SYSTEM_SMTP_URL: optional,
  SYSTEM_MAIL_FROM: z.string().default("Applora <no-reply@applora.local>"),

  /** SMTP server used by the demo mailbox, normally Mailpit on localhost. */
  DEV_SMTP_HOST: z.string().default("localhost"),
  DEV_SMTP_PORT: z.coerce.number().int().default(1025),

  SEARCH_INTERVAL_HOURS: z.coerce.number().positive().default(6),
  /** Free remote-job sources that need no key, comma-separated. Empty turns them off. */
  FREE_JOB_SOURCES: z.string().default("himalayas,jobicy"),
  /** Daily limits on calls made with Applora's own (paid) keys, per user. Calls on a user's own keys aren't limited. */
  PLATFORM_AI_CALLS_PER_DAY: z.coerce.number().int().min(0).default(120),
  PLATFORM_SEARCH_CALLS_PER_DAY: z.coerce.number().int().min(0).default(80),
  /** Comma-separated emails that get the admin pages, for setting up the first admin. */
  ADMIN_EMAILS: z
    .string()
    .optional()
    .transform((v) =>
      (v ?? "")
        .split(",")
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean),
    ),
  MAX_UPLOAD_MB: z.coerce.number().positive().default(5),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error("Invalid environment configuration:");
  for (const issue of parsed.error.issues) console.error(`  ${issue.path.join(".")}: ${issue.message}`);
  process.exit(1);
}

export const config = parsed.data;
export const isProd = config.NODE_ENV === "production";

const localHost = (url: string) => /^(localhost|127\.0\.0\.1|\[::1\]|.+\.localhost|.+\.test)$/i.test(new URL(url).hostname);

/**
 * Development helpers (free Pro upgrade without Stripe, the Mailpit demo mailbox, the default inbound secret, private addresses)
 * only switch on for a development or test build whose web address is on this machine. A server that is reachable from outside
 * never gets them, even if NODE_ENV is set wrong.
 */
export const devMode = !isProd && localHost(config.APP_URL);
if (!isProd && !devMode) {
  console.warn(`NODE_ENV is ${config.NODE_ENV} but APP_URL (${config.APP_URL}) isn't local, so development helpers stay off.`);
}

/** User-supplied servers may point at private addresses only in local development or when explicitly allowed. */
export const allowPrivateNetwork = devMode || config.ALLOW_PRIVATE_NETWORK;

/** The session cookie needs HTTPS to be marked Secure; local http development can't use it. */
export const secureCookies = config.APP_URL.startsWith("https://");

export const features = {
  ai: Boolean(config.ANTHROPIC_API_KEY),
  serpapi: Boolean(config.SERPAPI_KEY),
  jsearch: Boolean(config.JSEARCH_API_KEY),
  adzuna: Boolean(config.ADZUNA_APP_ID && config.ADZUNA_APP_KEY),
  xSearch: Boolean(config.X_BEARER_TOKEN),
  google: Boolean(config.GOOGLE_CLIENT_ID && config.GOOGLE_CLIENT_SECRET),
  microsoft: Boolean(config.MICROSOFT_CLIENT_ID && config.MICROSOFT_CLIENT_SECRET),
  linkedin: Boolean(config.LINKEDIN_CLIENT_ID && config.LINKEDIN_CLIENT_SECRET),
  x: Boolean(config.X_CLIENT_ID),
  stripe: Boolean(config.STRIPE_SECRET_KEY && config.STRIPE_PRO_PRICE_ID),
  facebookPages: Boolean(config.FACEBOOK_APP_ID && config.FACEBOOK_APP_SECRET),
  inboundEmail: Boolean(config.INBOUND_EMAIL_DOMAIN),
};

/** Without Stripe keys in local development, upgrading switches the plan instantly so the flow can be tried. */
export const billingDevMode = !features.stripe && devMode;
