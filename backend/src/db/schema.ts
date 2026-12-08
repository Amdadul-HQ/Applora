import { relations, sql } from "drizzle-orm";
import { boolean, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

export const planEnum = pgEnum("plan", ["free", "pro"]);
export const jobSourceEnum = pgEnum("job_source", ["google", "jsearch", "adzuna", "x", "manual", "facebook", "himalayas", "jobicy", "google_web"]);
export const userJobStatusEnum = pgEnum("user_job_status", ["new", "saved", "hidden", "applied"]);
export const mailProviderEnum = pgEnum("mail_provider", ["gmail", "outlook", "smtp"]);
export const socialProviderEnum = pgEnum("social_provider", ["linkedin", "x"]);
export const applicationStatusEnum = pgEnum("application_status", ["draft", "queued", "sending", "sent", "failed"]);
export const applicationOriginEnum = pgEnum("application_origin", ["manual", "auto"]);
export const researchStatusEnum = pgEnum("research_status", ["pending", "ready", "failed"]);
export const keyProviderEnum = pgEnum("key_provider", [
  "anthropic",
  "serpapi",
  "jsearch",
  "adzuna",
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
]);
export const keyStatusEnum = pgEnum("key_status", ["ok", "invalid"]);
/** Where an application stands after it went out. Separate from `status`, which only tracks email delivery. */
export const applicationStageEnum = pgEnum("application_stage", [
  "applied",
  "replied",
  "interviewing",
  "offer",
  "accepted",
  "rejected",
  "withdrawn",
]);
/** How the user applied: an email Applora sent, or somewhere else (the company's site, LinkedIn, in person). */
export const applicationMethodEnum = pgEnum("application_method", ["email", "external"]);
export const applicationEventEnum = pgEnum("application_event", [
  "created",
  "sent",
  "stage",
  "note",
  "follow_up",
  "interview",
  "contact",
  "reply",
]);
/** A person writing back, an out-of-office or similar automatic answer, or a delivery failure notice. */
export const replyKindEnum = pgEnum("reply_kind", ["reply", "auto_reply", "bounce"]);
export const interviewKindEnum = pgEnum("interview_kind", ["phone", "video", "onsite", "assessment", "other"]);
export const postChannelEnum = pgEnum("post_channel", ["facebook_page", "facebook_email"]);
export const postVerdictEnum = pgEnum("post_verdict", ["added", "not_hiring", "no_match", "expired", "scam", "duplicate", "error"]);

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
};

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  passwordHash: text("password_hash").notNull(),
  plan: planEnum("plan").notNull().default("free"),
  stripeCustomerId: text("stripe_customer_id").unique(),
  stripeSubscriptionId: text("stripe_subscription_id"),
  planRenewsAt: timestamp("plan_renews_at", { withTimezone: true }),
  /** How the user pays for Pro. SSLCommerz payments are one-off, so their Pro ends at planRenewsAt unless they pay again. */
  billingProvider: text("billing_provider").$type<"stripe" | "sslcommerz">(),
  /** Which saved AI key to use when the user has more than one. */
  aiProvider: keyProviderEnum("ai_provider"),
  /** Secret part of the user's personal address for forwarded Facebook group emails. */
  inboundToken: text("inbound_token").unique(),
  /** Set once the user opens the confirmation link while signed in. Mailboxes, API keys and forwarding need it. */
  emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true }),
  /** Follow-up and interview reminder emails. */
  emailReminders: boolean("email_reminders").notNull().default(true),
  /** Can open the admin pages. Also granted by listing the email in ADMIN_EMAILS. */
  isAdmin: boolean("is_admin").notNull().default(false),
  ...timestamps,
});

export const sessions = pgTable(
  "sessions",
  {
    /** SHA-256 of the cookie token. The raw token is never stored. */
    id: text("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    userAgent: text("user_agent"),
    ip: text("ip"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

export const passwordResets = pgTable(
  "password_resets",
  {
    /** SHA-256 of the emailed token. */
    id: text("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("password_resets_user_idx").on(t.userId)],
);

/** Links that confirm a user owns their email address. Only a hash of the emailed token is stored. */
export const emailVerifications = pgTable(
  "email_verifications",
  {
    id: text("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** The address the link was sent to. If the account's email changes later, the old link stops working. */
    email: text("email").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("email_verifications_user_idx").on(t.userId)],
);

export const jobRoles = pgTable(
  "job_roles",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    keywords: text("keywords")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    location: text("location"),
    country: text("country").notNull().default("us"),
    remoteOnly: boolean("remote_only").notNull().default(false),
    minSalary: integer("min_salary"),
    salaryCurrency: text("salary_currency").notNull().default("USD"),
    active: boolean("active").notNull().default(true),
    lastSearchedAt: timestamp("last_searched_at", { withTimezone: true }),
    /** Last search that used every provider, including the platform's keys. Free roles get one a day. */
    fullSearchedAt: timestamp("full_searched_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [index("job_roles_user_idx").on(t.userId), index("job_roles_due_idx").on(t.active, t.lastSearchedAt)],
);

export const resumes = pgTable(
  "resumes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    fileName: text("file_name").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    storageKey: text("storage_key").notNull(),
    textContent: text("text_content").notNull().default(""),
    isDefault: boolean("is_default").notNull().default(false),
    ...timestamps,
  },
  (t) => [index("resumes_user_idx").on(t.userId)],
);

export const resumeRoles = pgTable(
  "resume_roles",
  {
    resumeId: uuid("resume_id")
      .notNull()
      .references(() => resumes.id, { onDelete: "cascade" }),
    roleId: uuid("role_id")
      .notNull()
      .references(() => jobRoles.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.resumeId, t.roleId] }), index("resume_roles_role_idx").on(t.roleId)],
);

export const jobs = pgTable(
  "jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    source: jobSourceEnum("source").notNull(),
    externalId: text("external_id").notNull(),
    title: text("title").notNull(),
    company: text("company").notNull(),
    location: text("location"),
    remote: boolean("remote").notNull().default(false),
    description: text("description").notNull().default(""),
    url: text("url"),
    applyUrl: text("apply_url"),
    applyEmail: text("apply_email"),
    salaryMin: integer("salary_min"),
    salaryMax: integer("salary_max"),
    salaryCurrency: text("salary_currency"),
    salaryPeriod: text("salary_period"),
    salaryEstimated: boolean("salary_estimated").notNull().default(false),
    salaryText: text("salary_text"),
    via: text("via"),
    postedAt: timestamp("posted_at", { withTimezone: true }),
    /** Last day to apply, when the post states one. */
    deadline: timestamp("deadline", { withTimezone: true }),
    /** Set for jobs a user imported by hand, so only that user sees them in search results. */
    importedBy: uuid("imported_by").references(() => users.id, { onDelete: "cascade" }),
    /**
     * Same posting, whatever the source: normalized title, company and city. Google and JSearch often return one job
     * under different ids; the fingerprint stops it becoming two jobs for a user (and two applications).
     */
    fingerprint: text("fingerprint"),
    ...timestamps,
  },
  (t) => [uniqueIndex("jobs_source_external_idx").on(t.source, t.externalId), index("jobs_fingerprint_idx").on(t.fingerprint)],
);

export const userJobs = pgTable(
  "user_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    roleId: uuid("role_id").references(() => jobRoles.id, { onDelete: "set null" }),
    matchScore: integer("match_score").notNull().default(0),
    matchReasons: jsonb("match_reasons").$type<string[]>().notNull().default([]),
    status: userJobStatusEnum("status").notNull().default("new"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("user_jobs_user_job_idx").on(t.userId, t.jobId),
    index("user_jobs_user_score_idx").on(t.userId, t.matchScore),
    index("user_jobs_job_idx").on(t.jobId),
  ],
);

export type ResearchReport = {
  /** False when the AI provider couldn't search the web, so the report relies on the model's own knowledge. */
  liveSearch?: boolean;
  summary: string;
  whatTheyDo: string;
  sizeAndStage: string;
  recentNews: string[];
  cultureAndReviews: string;
  salaryInsights: string;
  interviewProcess: string;
  redFlags: string[];
  strengths: string[];
  recommendation: "strong_apply" | "apply" | "consider" | "avoid";
  recommendationReason: string;
  tailoringTips: string[];
};

export const companyResearch = pgTable(
  "company_research",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    jobId: uuid("job_id").references(() => jobs.id, { onDelete: "set null" }),
    companyName: text("company_name").notNull(),
    companyKey: text("company_key").notNull(),
    status: researchStatusEnum("status").notNull().default("pending"),
    report: jsonb("report").$type<ResearchReport>(),
    sources: jsonb("sources").$type<{ title: string; url: string }[]>().notNull().default([]),
    model: text("model"),
    error: text("error"),
    ...timestamps,
  },
  (t) => [index("company_research_user_company_idx").on(t.userId, t.companyKey), index("company_research_job_idx").on(t.jobId)],
);

export const mailAccounts = pgTable(
  "mail_accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    provider: mailProviderEnum("provider").notNull(),
    email: text("email").notNull(),
    displayName: text("display_name"),
    /** AES-256-GCM encrypted JSON: OAuth tokens or SMTP settings. */
    credentials: text("credentials").notNull(),
    isDefault: boolean("is_default").notNull().default(false),
    lastError: text("last_error"),
    /** SMTP mailboxes only: check the inbox over IMAP for replies to applications. IMAP settings live in `credentials`. */
    inboxEnabled: boolean("inbox_enabled").notNull().default(false),
    inboxCheckedAt: timestamp("inbox_checked_at", { withTimezone: true }),
    inboxError: text("inbox_error"),
    /** IMAP UIDVALIDITY and the highest UID already looked at, so each check only reads new mail. */
    inboxUidValidity: text("inbox_uid_validity"),
    inboxLastUid: integer("inbox_last_uid"),
    ...timestamps,
  },
  (t) => [index("mail_accounts_user_idx").on(t.userId), index("mail_accounts_inbox_idx").on(t.inboxEnabled, t.inboxCheckedAt)],
);

export const socialConnections = pgTable(
  "social_connections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    provider: socialProviderEnum("provider").notNull(),
    externalId: text("external_id").notNull(),
    handle: text("handle"),
    profile: jsonb("profile").$type<Record<string, unknown>>().notNull().default({}),
    credentials: text("credentials").notNull(),
    ...timestamps,
  },
  (t) => [uniqueIndex("social_user_provider_idx").on(t.userId, t.provider)],
);

export const autoApplyRules = pgTable(
  "auto_apply_rules",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    roleId: uuid("role_id")
      .notNull()
      .references(() => jobRoles.id, { onDelete: "cascade" }),
    resumeId: uuid("resume_id")
      .notNull()
      .references(() => resumes.id, { onDelete: "cascade" }),
    mailAccountId: uuid("mail_account_id")
      .notNull()
      .references(() => mailAccounts.id, { onDelete: "cascade" }),
    minMatchScore: integer("min_match_score").notNull().default(70),
    dailyLimit: integer("daily_limit").notNull().default(10),
    requireApproval: boolean("require_approval").notNull().default(true),
    useAi: boolean("use_ai").notNull().default(true),
    active: boolean("active").notNull().default(true),
    lastRunAt: timestamp("last_run_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [uniqueIndex("auto_apply_user_role_idx").on(t.userId, t.roleId), index("auto_apply_role_idx").on(t.roleId)],
);

export const applications = pgTable(
  "applications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    resumeId: uuid("resume_id").references(() => resumes.id, { onDelete: "set null" }),
    mailAccountId: uuid("mail_account_id").references(() => mailAccounts.id, { onDelete: "set null" }),
    ruleId: uuid("rule_id").references(() => autoApplyRules.id, { onDelete: "set null" }),
    origin: applicationOriginEnum("origin").notNull().default("manual"),
    toEmail: text("to_email").notNull(),
    subject: text("subject").notNull(),
    body: text("body").notNull(),
    status: applicationStatusEnum("status").notNull().default("draft"),
    error: text("error"),
    messageId: text("message_id"),
    /** When the email went out, or when the user applied elsewhere. */
    sentAt: timestamp("sent_at", { withTimezone: true }),
    method: applicationMethodEnum("method").notNull().default("email"),
    /** Null until the application is out; then where it stands. */
    stage: applicationStageEnum("stage"),
    stageChangedAt: timestamp("stage_changed_at", { withTimezone: true }),
    /** The day to chase this application. Set a week after applying by default. */
    followUpAt: timestamp("follow_up_at", { withTimezone: true }),
    followUpNotifiedAt: timestamp("follow_up_notified_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    index("applications_user_stage_idx").on(t.userId, t.stage),
    index("applications_follow_up_idx").on(t.followUpAt),
    index("applications_user_status_idx").on(t.userId, t.status),
    uniqueIndex("applications_user_job_idx").on(t.userId, t.jobId),
    // Foreign keys that are cascaded or nulled when a job, CV, mailbox or rule is deleted.
    index("applications_job_idx").on(t.jobId),
    index("applications_resume_idx").on(t.resumeId),
    index("applications_mailbox_idx").on(t.mailAccountId),
    index("applications_rule_idx").on(t.ruleId),
  ],
);

/** API keys a user brings. The secret is AES-256-GCM encrypted; only the last 4 characters are kept readable. */
export const userApiKeys = pgTable(
  "user_api_keys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    provider: keyProviderEnum("provider").notNull(),
    secret: text("secret").notNull(),
    hint: text("hint").notNull(),
    /** AI keys: the model to use, the models the key can reach, and the API address that worked. */
    model: text("model"),
    models: jsonb("models").$type<string[]>().notNull().default([]),
    baseUrl: text("base_url"),
    status: keyStatusEnum("status").notNull().default("ok"),
    lastError: text("last_error"),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [uniqueIndex("user_api_keys_user_provider_idx").on(t.userId, t.provider)],
);

/** Public Facebook Pages a user follows for job posts. */
export const facebookPages = pgTable(
  "facebook_pages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** Page ID once Meta resolves it, else the username from the URL. */
    pageRef: text("page_ref").notNull(),
    name: text("name").notNull(),
    url: text("url").notNull(),
    active: boolean("active").notNull().default(true),
    lastFetchedAt: timestamp("last_fetched_at", { withTimezone: true }),
    lastPostAt: timestamp("last_post_at", { withTimezone: true }),
    lastError: text("last_error"),
    /** Last time a fetch was tried, even if it failed. lastFetchedAt only moves on success, so no posts are skipped. */
    lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("facebook_pages_user_ref_idx").on(t.userId, t.pageRef),
    index("facebook_pages_due_idx").on(t.active, t.lastAttemptAt),
  ],
);

/** Every social post Applora checked for a user, with the verdict, so the user can see why a post was or wasn't added. */
export const sourcePosts = pgTable(
  "source_posts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    channel: postChannelEnum("channel").notNull(),
    externalId: text("external_id").notNull(),
    sourceName: text("source_name"),
    text: text("text").notNull(),
    url: text("url"),
    postedAt: timestamp("posted_at", { withTimezone: true }),
    verdict: postVerdictEnum("verdict").notNull(),
    reason: text("reason"),
    title: text("title"),
    deadline: timestamp("deadline", { withTimezone: true }),
    jobId: uuid("job_id").references(() => jobs.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("source_posts_user_channel_ext_idx").on(t.userId, t.channel, t.externalId),
    index("source_posts_user_created_idx").on(t.userId, t.createdAt),
    index("source_posts_job_idx").on(t.jobId),
  ],
);

export const usersRelations = relations(users, ({ many }) => ({
  roles: many(jobRoles),
  resumes: many(resumes),
}));

export type User = typeof users.$inferSelect;
export type JobRole = typeof jobRoles.$inferSelect;
export type Resume = typeof resumes.$inferSelect;
export type Job = typeof jobs.$inferSelect;
export type NewJob = typeof jobs.$inferInsert;
export type UserJob = typeof userJobs.$inferSelect;
export type MailAccount = typeof mailAccounts.$inferSelect;
export type Application = typeof applications.$inferSelect;
export type AutoApplyRule = typeof autoApplyRules.$inferSelect;
export type UserApiKey = typeof userApiKeys.$inferSelect;
export type FacebookPage = typeof facebookPages.$inferSelect;
export type SourcePost = typeof sourcePosts.$inferSelect;

/** Everything that happened to an application, newest last: created, sent, stage changes, notes, interviews. */
export const applicationEvents = pgTable(
  "application_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    type: applicationEventEnum("type").notNull(),
    /** A note's text, or a short description such as "Moved to Interviewing". */
    body: text("body").notNull().default(""),
    meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("application_events_app_idx").on(t.applicationId, t.createdAt)],
);

export const interviews = pgTable(
  "interviews",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    durationMinutes: integer("duration_minutes").notNull().default(60),
    kind: interviewKindEnum("kind").notNull().default("video"),
    /** Address, meeting link or phone number. */
    location: text("location"),
    withWhom: text("with_whom"),
    notes: text("notes").notNull().default(""),
    remindedAt: timestamp("reminded_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [index("interviews_user_starts_idx").on(t.userId, t.startsAt), index("interviews_app_idx").on(t.applicationId)],
);

/** Recruiters, hiring managers and referrers, kept per company and optionally tied to one application. */
export const contacts = pgTable(
  "contacts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** normalizeCompany() of the company name, so contacts group with that company's jobs. */
    companyKey: text("company_key").notNull(),
    companyName: text("company_name").notNull(),
    applicationId: uuid("application_id").references(() => applications.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    title: text("title"),
    email: text("email"),
    phone: text("phone"),
    linkedinUrl: text("linkedin_url"),
    notes: text("notes").notNull().default(""),
    ...timestamps,
  },
  (t) => [index("contacts_user_company_idx").on(t.userId, t.companyKey), index("contacts_app_idx").on(t.applicationId)],
);

/**
 * Emails that answer an application, found by checking the user's inbox. Only messages tied to an application are kept;
 * the rest of the inbox is never stored.
 */
export const mailReplies = pgTable(
  "mail_replies",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    mailAccountId: uuid("mail_account_id").references(() => mailAccounts.id, { onDelete: "set null" }),
    /** The RFC 5322 Message-ID, or a stand-in built from the mailbox and UID when the message has none. */
    messageId: text("message_id").notNull(),
    kind: replyKindEnum("kind").notNull().default("reply"),
    fromEmail: text("from_email").notNull(),
    fromName: text("from_name"),
    subject: text("subject").notNull().default(""),
    /** Plain-text body, without the quoted original where it can be told apart. */
    text: text("text").notNull().default(""),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull(),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("mail_replies_app_message_idx").on(t.applicationId, t.messageId),
    index("mail_replies_user_received_idx").on(t.userId, t.receivedAt),
    index("mail_replies_mailbox_idx").on(t.mailAccountId),
  ],
);

export type MailReply = typeof mailReplies.$inferSelect;
export type Interview = typeof interviews.$inferSelect;
export type Contact = typeof contacts.$inferSelect;

/** Every call made on a paid API (AI or job search), so spend can be capped per user and seen on the admin page. */
export const usageEvents = pgTable(
  "usage_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").$type<"ai" | "search">().notNull(),
    /** What it was for: draft_email, research, parse_post, assess_posts, or the search provider's id. */
    operation: text("operation").notNull(),
    /** "platform" is Applora's key (Applora pays); "own" is the user's key (they pay). */
    keySource: text("key_source").$type<"platform" | "own">().notNull(),
    ok: boolean("ok").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("usage_events_user_created_idx").on(t.userId, t.createdAt), index("usage_events_created_idx").on(t.createdAt)],
);

/** Server errors, grouped by where they come from, so the same failure is one row with a count instead of a flood. */
export const appErrors = pgTable(
  "app_errors",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    fingerprint: text("fingerprint").notNull().unique(),
    source: text("source").$type<"api" | "worker" | "web">().notNull(),
    message: text("message").notNull(),
    stack: text("stack"),
    /** The route ("POST /api/applications/send") or queue ("mail") it happened in. */
    where: text("where"),
    lastUserId: uuid("last_user_id"),
    count: integer("count").notNull().default(1),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (t) => [index("app_errors_last_seen_idx").on(t.lastSeenAt)],
);

/** What admins changed, and on whose account. */
export const adminActions = pgTable(
  "admin_actions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    adminId: uuid("admin_id").references(() => users.id, { onDelete: "set null" }),
    adminEmail: text("admin_email").notNull(),
    action: text("action").notNull(),
    targetType: text("target_type").notNull(),
    targetId: text("target_id"),
    details: jsonb("details").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("admin_actions_created_idx").on(t.createdAt)],
);

/**
 * How each payment gateway is set up, edited by admins on the Payments tab. Keys and passwords are encrypted together
 * in `secrets`; `options` holds what isn't secret (price ID, BDT price, sandbox or live).
 */
export const paymentSettings = pgTable("payment_settings", {
  provider: text("provider").$type<"stripe" | "sslcommerz">().primaryKey(),
  enabled: boolean("enabled").notNull().default(false),
  options: jsonb("options").$type<Record<string, unknown>>().notNull().default({}),
  secrets: text("secrets"),
  updatedBy: text("updated_by"),
  ...timestamps,
});

/** One-off payments (SSLCommerz). Stripe subscriptions are tracked on the user from Stripe's webhooks instead. */
export const payments = pgTable(
  "payments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    provider: text("provider").$type<"sslcommerz">().notNull(),
    /** Our id for the payment, sent to the gateway and echoed back on every callback. */
    tranId: text("tran_id").notNull().unique(),
    amount: text("amount").notNull(),
    currency: text("currency").notNull(),
    status: text("status").$type<"pending" | "paid" | "failed" | "cancelled">().notNull().default("pending"),
    /** The gateway's validation id and how the customer paid (bKash, card...), once paid. */
    valId: text("val_id"),
    method: text("method"),
    days: integer("days").notNull().default(30),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [index("payments_user_idx").on(t.userId, t.createdAt)],
);
