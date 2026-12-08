export type Plan = "free" | "pro";

export type Limits = {
  roles: number;
  resumes: number;
  applicationsPerMonth: number;
  researchPerMonth: number;
  searchesPerDay: number;
  autoApply: boolean;
  aiEmails: boolean;
};

export type Usage = { roles: number; resumes: number; applicationsThisMonth: number; researchThisMonth: number };

export type AiProviderId =
  "anthropic" | "openai" | "gemini" | "glm" | "deepseek" | "mistral" | "groq" | "xai" | "openrouter" | "qwen" | "moonshot" | "custom";
export type KeyProvider = AiProviderId | "serpapi" | "jsearch" | "adzuna";
export type KeySource = "own" | "platform";

/** Which features this user can use, and whose key pays for them. */
export type Access = {
  ai: {
    enabled: boolean;
    source: KeySource | null;
    provider: AiProviderId | null;
    providerLabel: string | null;
    model: string | null;
    liveSearch: boolean;
  };
  aiEmails: boolean;
  ownSearch: boolean;
  researchPerMonth: number;
  searchesPerDay: number;
  sources: Record<"serpapi" | "jsearch" | "adzuna", KeySource | null>;
};

export type ApiKeyProvider = {
  id: KeyProvider;
  kind: "ai" | "search";
  label: string;
  unlocks: string;
  getUrl: string;
  needsAppId?: boolean;
  needsBaseUrl?: boolean;
  needsModel?: boolean;
  keyPrefix?: string;
  liveSearch?: boolean;
  testCost: string;
  saved: {
    hint: string;
    model: string | null;
    models: string[];
    status: "ok" | "invalid";
    lastError: string | null;
    lastUsedAt: string | null;
    updatedAt: string;
  } | null;
};

export type Me = {
  user: {
    id: string;
    email: string;
    name: string;
    plan: Plan;
    planRenewsAt: string | null;
    emailVerified: boolean;
    emailReminders: boolean;
    isAdmin: boolean;
    createdAt: string;
  };
  usage: Usage;
  limits: Limits;
  access: Access;
};

export type Meta = {
  features: Record<string, boolean> & { ai: boolean; billingDevMode: boolean };
  plans: Record<Plan, { name: string; priceMonthly: number; limits: Limits }>;
};

export type JobSource = "google" | "jsearch" | "adzuna" | "x" | "manual" | "facebook" | "himalayas" | "jobicy" | "google_web";

export type JobSummary = {
  id: string;
  source: JobSource;
  title: string;
  company: string;
  location: string | null;
  remote: boolean;
  salary: string | null;
  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency: string | null;
  salaryPeriod: string | null;
  salaryEstimated: boolean;
  via: string | null;
  url: string | null;
  applyUrl: string | null;
  applyEmail: string | null;
  postedAt: string | null;
  deadline: string | null;
};

export type UserJobStatus = "new" | "saved" | "hidden" | "applied";
export type ApplicationStatus = "draft" | "queued" | "sending" | "sent" | "failed";
export type Stage = "applied" | "replied" | "interviewing" | "offer" | "accepted" | "rejected" | "withdrawn";

export type JobRow = {
  id: string;
  status: UserJobStatus;
  roleId: string | null;
  matchScore: number;
  matchReasons: string[];
  createdAt: string;
  job: JobSummary;
  application: { id: string; status: ApplicationStatus } | null;
};

export type ResearchReport = {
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

export type Research = {
  id: string;
  companyName: string;
  status: "pending" | "ready" | "failed";
  report: ResearchReport | null;
  sources: { title: string; url: string }[];
  model: string | null;
  error: string | null;
  createdAt: string;
};

export type Application = {
  id: string;
  jobId: string;
  resumeId: string | null;
  mailAccountId: string | null;
  ruleId: string | null;
  origin: "manual" | "auto";
  toEmail: string;
  subject: string;
  body: string;
  status: ApplicationStatus;
  error: string | null;
  sentAt: string | null;
  method: "email" | "external";
  stage: Stage | null;
  stageChangedAt: string | null;
  followUpAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ApplicationRow = Application & {
  job: { id: string; title: string; company: string; location: string | null; applyUrl?: string | null };
  userJobId: string | null;
  resume: { id: string; label: string; fileName: string } | null;
  mailbox: { id: string; email: string; provider: MailProvider } | null;
  nextInterviewAt?: string | null;
};

export type ApplicationList = {
  items: ApplicationRow[];
  total: number;
  page: number;
  pageSize: number;
  counts: Partial<Record<Stage | "outbox", number>>;
};

export type TimelineEvent = {
  id: string;
  type: "created" | "sent" | "stage" | "note" | "follow_up" | "interview" | "contact" | "reply";
  body: string;
  meta: Record<string, unknown>;
  createdAt: string;
};

export type InterviewKind = "phone" | "video" | "onsite" | "assessment" | "other";
export type Interview = {
  id: string;
  applicationId: string;
  startsAt: string;
  durationMinutes: number;
  kind: InterviewKind;
  location: string | null;
  withWhom: string | null;
  notes: string;
  job?: { title: string; company: string };
};

export type Contact = {
  id: string;
  companyKey: string;
  companyName: string;
  applicationId: string | null;
  name: string;
  title: string | null;
  email: string | null;
  phone: string | null;
  linkedinUrl: string | null;
  notes: string;
};

export type ApplicationDetail = {
  application: ApplicationRow;
  job: {
    id: string;
    title: string;
    company: string;
    location: string | null;
    url: string | null;
    applyUrl: string | null;
    salary: string | null;
    salaryEstimated: boolean;
    salaryMin: number | null;
    salaryMax: number | null;
    salaryCurrency: string | null;
    salaryPeriod: string | null;
    deadline: string | null;
  };
  companyKey: string | null;
  events: TimelineEvent[];
  interviews: Interview[];
  contacts: Contact[];
  replies: MailReply[];
};

export type ReplyKind = "reply" | "auto_reply" | "bounce";
/** An email found in the user's inbox that answers this application. */
export type MailReply = {
  id: string;
  kind: ReplyKind;
  fromEmail: string;
  fromName: string | null;
  subject: string;
  text: string;
  receivedAt: string;
  readAt: string | null;
};

export type ResearchRecommendation = "strong_apply" | "apply" | "consider" | "avoid";

export type CompanySummary = {
  key: string;
  name: string;
  /** The company's website, when a posting links to it or lists a company address. */
  domain: string | null;
  jobs: number;
  /** Jobs still marked new. */
  newJobs: number;
  bestMatch: number;
  applications: number;
  /** Unsent drafts or failed sends. */
  drafts: number;
  contacts: number;
  /** Up to three saved contacts' names. */
  people: string[];
  furthestStage: Stage | null;
  remote: boolean;
  locations: string[];
  research: { recommendation: ResearchRecommendation | null; createdAt: string } | null;
  lastActivity: string | null;
};

export type CompanyDetail = {
  key: string;
  name: string;
  domain: string | null;
  lastActivity: string | null;
  jobs: {
    userJobId: string;
    status: UserJobStatus;
    matchScore: number;
    title: string;
    location: string | null;
    remote: boolean;
    salary: string | null;
    via: string | null;
    source: JobSource;
    postedAt: string | null;
    deadline: string | null;
    application: { id: string; status: ApplicationStatus; stage: Stage | null; method: "email" | "external"; sentAt: string | null } | null;
  }[];
  contacts: Contact[];
  research: { id: string; createdAt: string; report: ResearchReport | null } | null;
};

export type JobDetail = JobRow & {
  job: JobSummary & { description: string };
  role: { id: string; title: string } | null;
  application: Application | null;
  research: Research | null;
};

export type SearchReport = {
  found: number;
  added: number;
  at: string;
  providers: { id: string; ok: boolean; count: number; error?: string }[];
};

export type Role = {
  id: string;
  title: string;
  keywords: string[];
  location: string | null;
  country: string;
  remoteOnly: boolean;
  minSalary: number | null;
  salaryCurrency: string;
  active: boolean;
  lastSearchedAt: string | null;
  createdAt: string;
  lastSearch: SearchReport | null;
};

export type Resume = {
  id: string;
  label: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  isDefault: boolean;
  createdAt: string;
  words: number;
  preview: string;
  roleIds: string[];
};

export type MailProvider = "gmail" | "outlook" | "smtp";

export type MailAccount = {
  id: string;
  provider: MailProvider;
  email: string;
  displayName: string | null;
  isDefault: boolean;
  lastError: string | null;
  createdAt: string;
  /** SMTP mailboxes only: checking the inbox for replies over IMAP. */
  inbox: { enabled: boolean; host: string; port: number; secure: boolean; checkedAt: string | null; error: string | null } | null;
};

export type Connections = {
  mailAccounts: MailAccount[];
  social: { id: string; provider: "linkedin" | "x"; handle: string | null; createdAt: string }[];
  providers: Record<"google" | "microsoft" | "linkedin" | "x", { label: string; configured: boolean }>;
  demoMailboxAvailable: boolean;
};

export type Rule = {
  id: string;
  roleId: string;
  resumeId: string;
  mailAccountId: string;
  minMatchScore: number;
  dailyLimit: number;
  requireApproval: boolean;
  useAi: boolean;
  active: boolean;
  lastRunAt: string | null;
  roleTitle: string;
  resumeLabel: string;
  mailboxEmail: string;
  lastResult: { running?: boolean; drafted?: number; queued?: number; skipped?: number; reason?: string; at: string } | null;
};

export type Dashboard = {
  jobs: { total: number; fresh: number; strong: number; avg: number };
  applications: Partial<Record<ApplicationStatus, number>>;
  topJobs: JobRow[];
  recentApplications: {
    id: string;
    status: ApplicationStatus;
    stage: Stage | null;
    origin: "manual" | "auto";
    subject: string;
    sentAt: string | null;
    updatedAt: string;
    job: { title: string; company: string };
  }[];
  roles: { id: string; title: string; lastSearchedAt: string | null; active: boolean }[];
  pipeline: Partial<Record<Stage, number>>;
  responseRate: number | null;
  followUps: { id: string; followUpAt: string; stage: Stage; job: { title: string; company: string } }[];
  upcomingInterviews: {
    id: string;
    applicationId: string;
    startsAt: string;
    kind: InterviewKind;
    job: { title: string; company: string };
  }[];
  newReplies: {
    id: string;
    applicationId: string;
    kind: ReplyKind;
    fromEmail: string;
    fromName: string | null;
    subject: string;
    receivedAt: string;
    job: { title: string; company: string };
  }[];
};

export type Billing = {
  plan: Plan;
  plans: Meta["plans"];
  limits: Limits;
  usage: Usage;
  stripeEnabled: boolean;
  /** Set when SSLCommerz is on: the Pro price in BDT and how many days one payment buys. */
  sslcommerz: { priceBdt: number; days: number } | null;
  billingProvider: "stripe" | "sslcommerz" | null;
  devMode: boolean;
  hasBillingAccount: boolean;
  user: Me["user"];
};

export type EmailKind = "recruiter" | "company" | "person";
export type EmailSource = "post" | "contacts" | "google" | "guess";

export type EmailCandidate = {
  email: string;
  kind: EmailKind;
  source: EmailSource;
  name: string | null;
  note: string | null;
  url: string | null;
};

export type EmailFinderResult = {
  candidates: EmailCandidate[];
  recommended: string | null;
  domain: string | null;
  searchedAt: string | null;
  canSearch: boolean;
};

export type PaymentProviderId = "stripe" | "sslcommerz";
export type PaymentProviderSettings = {
  provider: PaymentProviderId;
  enabled: boolean;
  options: Record<string, string | number | boolean>;
  /** The last characters of each saved secret, or null when it isn't saved. */
  secrets: Record<string, string | null>;
  ready: boolean;
  source: "database" | "env" | null;
  updatedAt: string | null;
  updatedBy: string | null;
};
export type AdminPayments = { providers: PaymentProviderSettings[]; urls: { stripeWebhook: string; sslcommerzIpn: string } };
