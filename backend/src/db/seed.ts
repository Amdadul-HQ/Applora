import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { and, eq } from "drizzle-orm";
import { isProd } from "../config.js";
import { hashPassword } from "../lib/auth.js";
import { encryptJson } from "../lib/crypto.js";
import { textPdf } from "../lib/pdf.js";
import { extractResumeText } from "../lib/resumeText.js";
import { storage } from "../lib/storage.js";
import { normalizeCompany } from "../lib/text.js";
import { redis } from "../queues.js";
import { demoSmtp } from "../services/mail.js";
import { storeAndScore } from "../services/search/index.js";
import type { FoundJob } from "../services/search/types.js";
import { db, pool } from "./index.js";
import {
  applicationEvents,
  applications,
  autoApplyRules,
  contacts,
  interviews,
  companyResearch,
  jobRoles,
  jobs,
  mailAccounts,
  resumeRoles,
  resumes,
  userJobs,
  users,
} from "./schema.js";

export const DEMO_EMAIL = "demo@applora.local";
export const DEMO_PASSWORD = "Demo12345";

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);

const CV_LINES = [
  { text: "Amina Rahman", size: 20, bold: true, gap: 0 },
  { text: "Senior Frontend Engineer  |  Dhaka, Bangladesh  |  amina.rahman@example.com", size: 10, gap: 20 },
  { text: "Summary", size: 13, bold: true, gap: 28 },
  { text: "Frontend engineer with 6 years building React and TypeScript products for SaaS and fintech teams.", gap: 18 },
  { text: "Led design systems, performance work and accessibility across web apps used by 400,000 people.", gap: 15 },
  { text: "Experience", size: 13, bold: true, gap: 26 },
  { text: "Senior Frontend Engineer, Shohoz Pay (2022 - present)", bold: true, gap: 18 },
  { text: "- Rebuilt the merchant dashboard in Next.js and TypeScript; cut load time from 4.1s to 1.3s.", gap: 15 },
  { text: "- Built a React component library with Storybook and Figma tokens used by 5 product squads.", gap: 15 },
  { text: "- Set up Playwright and Jest testing; raised coverage from 35% to 82%.", gap: 15 },
  { text: "Frontend Developer, BrainStation Digital (2019 - 2022)", bold: true, gap: 22 },
  { text: "- Shipped React and Redux apps for European clients; worked with Node.js, GraphQL and AWS.", gap: 15 },
  { text: "- Mentored 4 junior developers and ran weekly code reviews.", gap: 15 },
  { text: "Skills", size: 13, bold: true, gap: 26 },
  { text: "React, TypeScript, Next.js, JavaScript, Tailwind CSS, Redux, GraphQL, Node.js, Jest, Playwright,", gap: 18 },
  { text: "Storybook, Figma, accessibility (WCAG 2.2), web performance, CI/CD, AWS, Docker", gap: 15 },
  { text: "Education", size: 13, bold: true, gap: 26 },
  { text: "BSc in Computer Science and Engineering, BUET, 2019", gap: 18 },
];

const SAMPLE_JOBS: FoundJob[] = [
  {
    source: "google",
    externalId: "demo-northwind-frontend",
    title: "Senior Frontend Engineer (React, TypeScript)",
    company: "Northwind Labs",
    location: "Remote (Worldwide)",
    remote: true,
    description:
      "Northwind Labs builds analytics software for logistics teams. We're hiring a Senior Frontend Engineer to own our React and TypeScript dashboard.\n\nYou will:\n- Build fast, accessible UI in React, Next.js and TypeScript\n- Grow our design system with Storybook and Figma\n- Improve web performance and testing with Playwright\n\nYou have 5+ years with React and TypeScript, care about accessibility, and enjoy mentoring.\n\nTo apply, email your CV to careers@northwind.test with the subject 'Senior Frontend Engineer'.",
    url: "https://northwind.test/careers/senior-frontend",
    applyUrl: "https://northwind.test/careers/senior-frontend",
    applyEmail: "careers@northwind.test",
    salaryMin: 85000,
    salaryMax: 110000,
    salaryCurrency: "USD",
    salaryPeriod: "year",
    salaryEstimated: false,
    salaryText: "$85K–$110K a year",
    via: "LinkedIn",
    postedAt: daysAgo(1),
  },
  {
    source: "jsearch",
    externalId: "demo-kite-react",
    title: "React Developer",
    company: "Kite Commerce",
    location: "Dhaka, Bangladesh",
    remote: false,
    description:
      "Kite Commerce is an e-commerce platform for South Asian brands. We need a React Developer to build storefront features with React, Redux and Tailwind CSS. Experience with Next.js and GraphQL is a plus. Hybrid work, 3 days in our Gulshan office. Send your resume to jobs@kitecommerce.test.",
    url: "https://kitecommerce.test/jobs/react-developer",
    applyUrl: "https://kitecommerce.test/jobs/react-developer",
    applyEmail: "jobs@kitecommerce.test",
    salaryMin: 120000,
    salaryMax: 180000,
    salaryCurrency: "BDT",
    salaryPeriod: "month",
    salaryEstimated: false,
    salaryText: "৳120,000 – 180,000 per month",
    via: "Bdjobs",
    postedAt: daysAgo(2),
  },
  {
    source: "adzuna",
    externalId: "demo-helio-uiengineer",
    title: "UI Engineer, Design Systems",
    company: "Helio Health",
    location: "London, UK",
    remote: true,
    description:
      "Helio Health is hiring a UI Engineer for our design systems team. You'll build React components with TypeScript and Storybook, partner with designers in Figma, and lead accessibility (WCAG) across our patient apps. Remote within UK time zones ±3h.",
    url: "https://heliohealth.test/careers/ui-engineer",
    applyUrl: "https://heliohealth.test/careers/ui-engineer",
    applyEmail: null,
    salaryMin: 65000,
    salaryMax: 80000,
    salaryCurrency: "GBP",
    salaryPeriod: "year",
    salaryEstimated: true,
    salaryText: null,
    via: "Adzuna",
    postedAt: daysAgo(3),
  },
  {
    source: "google",
    externalId: "demo-pathao-frontend",
    title: "Frontend Engineer",
    company: "Pathfinder Mobility",
    location: "Dhaka, Bangladesh",
    remote: false,
    description:
      "Pathfinder Mobility is looking for a Frontend Engineer to work on our rider and merchant web apps using Vue.js and JavaScript. Some React experience welcome. You'll work closely with product managers and QA. Apply at hr@pathfinder.test.",
    url: "https://pathfinder.test/careers",
    applyUrl: "https://pathfinder.test/careers",
    applyEmail: "hr@pathfinder.test",
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    salaryPeriod: null,
    salaryEstimated: false,
    salaryText: null,
    via: "Company website",
    postedAt: daysAgo(4),
  },
  {
    source: "x",
    externalId: "demo-x-orbit",
    title: "Frontend Developer",
    company: "Orbit Studio",
    location: "Remote",
    remote: true,
    description:
      "We're hiring! Orbit Studio needs a Frontend Developer (React + TypeScript + Next.js) for a fintech client. Fully remote, contract-to-hire, $45-60/hour. DM us or send your CV to talent@orbitstudio.test #hiring #reactjs",
    url: "https://x.com/orbitstudio/status/1",
    applyUrl: "https://x.com/orbitstudio/status/1",
    applyEmail: "talent@orbitstudio.test",
    salaryMin: 45,
    salaryMax: 60,
    salaryCurrency: "USD",
    salaryPeriod: "hour",
    salaryEstimated: false,
    salaryText: "$45-60/hour",
    via: "@orbitstudio on X",
    postedAt: daysAgo(1),
  },
  {
    source: "jsearch",
    externalId: "demo-lumen-fullstack",
    title: "Full Stack Engineer (Node.js, React)",
    company: "Lumen Finance",
    location: "Singapore",
    remote: false,
    description:
      "Lumen Finance builds payments infrastructure. As a Full Stack Engineer you'll work across Node.js services and React front ends, with PostgreSQL, AWS and Docker. Fintech experience preferred. Relocation support available.",
    url: "https://lumenfinance.test/jobs/fullstack",
    applyUrl: "https://lumenfinance.test/jobs/fullstack",
    applyEmail: null,
    salaryMin: 7000,
    salaryMax: 9500,
    salaryCurrency: "SGD",
    salaryPeriod: "month",
    salaryEstimated: false,
    salaryText: "S$7,000 – 9,500 a month",
    via: "Glassdoor",
    postedAt: daysAgo(6),
  },
  {
    source: "manual",
    externalId: "demo-fb-craftly",
    title: "Junior Web Developer",
    company: "Craftly BD",
    location: "Chattogram, Bangladesh",
    remote: false,
    description:
      "Craftly BD (Facebook post): We are hiring a Junior Web Developer! Skills: HTML, CSS, JavaScript, WordPress. 0-2 years experience. Salary 25,000-35,000 BDT. Send CV to craftlybd.jobs@craftly.test",
    url: "https://facebook.com/craftlybd/posts/1",
    applyUrl: "https://facebook.com/craftlybd/posts/1",
    applyEmail: "craftlybd.jobs@craftly.test",
    salaryMin: 25000,
    salaryMax: 35000,
    salaryCurrency: "BDT",
    salaryPeriod: "month",
    salaryEstimated: false,
    salaryText: "25,000-35,000 BDT",
    via: "facebook.com",
    postedAt: daysAgo(5),
  },
];

async function removeDemo() {
  const [u] = await db.select().from(users).where(eq(users.email, DEMO_EMAIL));
  if (!u) return;
  const files = await db.select({ key: resumes.storageKey }).from(resumes).where(eq(resumes.userId, u.id));
  await db.delete(users).where(eq(users.id, u.id));
  await Promise.allSettled(files.map((f) => storage.delete(f.key)));
}

export async function seedDemo({ reset }: { reset: boolean }) {
  // The demo account has a published password and the Pro plan, so it must never appear on a real server by accident.
  if (isProd && process.env.ALLOW_DEMO_SEED !== "true") {
    throw new Error("Refusing to create the demo account in production. Set ALLOW_DEMO_SEED=true if you really want it.");
  }
  if (reset) await removeDemo();
  const [existing] = await db.select().from(users).where(eq(users.email, DEMO_EMAIL));
  if (existing) return { created: false };

  const [user] = await db
    .insert(users)
    .values({
      email: DEMO_EMAIL,
      name: "Amina Rahman",
      passwordHash: await hashPassword(DEMO_PASSWORD),
      plan: "pro",
      planRenewsAt: new Date(Date.now() + 30 * 86_400_000),
      emailVerifiedAt: new Date(),
    })
    .returning();

  const [frontend, design] = await db
    .insert(jobRoles)
    .values([
      {
        userId: user!.id,
        title: "Frontend Engineer",
        keywords: ["react", "typescript", "next.js", "accessibility"],
        location: "Dhaka",
        country: "us",
        remoteOnly: false,
        minSalary: 40000,
        salaryCurrency: "USD",
        lastSearchedAt: daysAgo(0),
      },
      {
        userId: user!.id,
        title: "UI Engineer",
        keywords: ["design system", "storybook", "figma"],
        location: null,
        country: "gb",
        remoteOnly: true,
        minSalary: null,
        salaryCurrency: "GBP",
        lastSearchedAt: daysAgo(0),
      },
    ])
    .returning();

  const pdf = textPdf(CV_LINES);
  const text = await extractResumeText(pdf, "application/pdf");
  const key = `resumes/${user!.id}/demo-cv.pdf`;
  await storage.put(key, pdf, "application/pdf");
  const [cv] = await db
    .insert(resumes)
    .values({
      userId: user!.id,
      label: "Frontend CV",
      fileName: "Amina-Rahman-Frontend-CV.pdf",
      mimeType: "application/pdf",
      sizeBytes: pdf.length,
      storageKey: key,
      textContent: text,
      isDefault: true,
    })
    .returning();
  await db.insert(resumeRoles).values([
    { resumeId: cv!.id, roleId: frontend!.id },
    { resumeId: cv!.id, roleId: design!.id },
  ]);

  const [mailbox] = await db
    .insert(mailAccounts)
    .values({
      userId: user!.id,
      provider: "smtp",
      email: "amina.rahman@example.com",
      displayName: "Demo mailbox (Mailpit)",
      credentials: encryptJson(demoSmtp()),
      isDefault: true,
    })
    .returning();

  const uiJob = SAMPLE_JOBS.find((j) => j.externalId === "demo-helio-uiengineer")!;
  await storeAndScore(
    frontend!,
    SAMPLE_JOBS.filter((j) => j !== uiJob),
    user!.id,
  );
  await storeAndScore(design!, [uiJob], user!.id);

  await db.insert(autoApplyRules).values({
    userId: user!.id,
    roleId: frontend!.id,
    resumeId: cv!.id,
    mailAccountId: mailbox!.id,
    minMatchScore: 60,
    dailyLimit: 5,
    requireApproval: true,
    useAi: true,
    active: true,
  });

  // One application already sent, so the history isn't empty.
  const [lumen] = await db.select().from(jobs).where(eq(jobs.externalId, "demo-lumen-fullstack"));
  const [sentApp] = await db
    .insert(applications)
    .values({
      userId: user!.id,
      jobId: lumen!.id,
      resumeId: cv!.id,
      mailAccountId: mailbox!.id,
      origin: "manual",
      toEmail: "talent@lumenfinance.test",
      subject: "Application for Full Stack Engineer – Amina Rahman",
      body: "Dear Lumen Finance hiring team,\n\nI'm applying for the Full Stack Engineer role. I've spent six years building React and TypeScript products, most recently payments dashboards at Shohoz Pay, and I work comfortably across Node.js and AWS.\n\nMy CV is attached. I'd be glad to talk.\n\nBest regards,\nAmina Rahman",
      status: "sent",
      sentAt: daysAgo(9),
      stage: "interviewing",
      stageChangedAt: daysAgo(3),
      followUpAt: daysAgo(-4),
    })
    .returning();
  // A small pipeline, so the board, timeline and dashboard have something to show.
  const inTwoDays = new Date(Date.now() + 2 * 86_400_000);
  inTwoDays.setUTCHours(9, 30, 0, 0);
  await db.insert(applicationEvents).values([
    { userId: user!.id, applicationId: sentApp!.id, type: "sent", body: "Sent to talent@lumenfinance.test", createdAt: daysAgo(9) },
    { userId: user!.id, applicationId: sentApp!.id, type: "stage", body: "Moved from Applied to Replied", createdAt: daysAgo(5) },
    {
      userId: user!.id,
      applicationId: sentApp!.id,
      type: "note",
      body: "Sadia from talent replied. She wants a 30-minute intro call and asked for my notice period.",
      createdAt: daysAgo(5),
    },
    { userId: user!.id, applicationId: sentApp!.id, type: "stage", body: "Moved from Replied to Interviewing", createdAt: daysAgo(3) },
    { userId: user!.id, applicationId: sentApp!.id, type: "interview", body: "Interview scheduled", createdAt: daysAgo(3) },
  ]);
  await db.insert(interviews).values({
    userId: user!.id,
    applicationId: sentApp!.id,
    startsAt: inTwoDays,
    durationMinutes: 45,
    kind: "video",
    location: "https://meet.example/lumen-intro",
    withWhom: "Sadia Islam, Talent Partner",
    notes: "Prepare the payments dashboard story and salary expectations.",
  });
  await db.insert(contacts).values({
    userId: user!.id,
    companyKey: normalizeCompany("Lumen Finance"),
    companyName: "Lumen Finance",
    applicationId: sentApp!.id,
    name: "Sadia Islam",
    title: "Talent Partner",
    email: "talent@lumenfinance.test",
  });

  // One applied on the company's site a while ago, now due a follow-up.
  const [helio] = await db.select().from(jobs).where(eq(jobs.externalId, "demo-helio-uiengineer"));
  const [external] = await db
    .insert(applications)
    .values({
      userId: user!.id,
      jobId: helio!.id,
      method: "external",
      toEmail: "",
      subject: "",
      body: "",
      status: "sent",
      sentAt: daysAgo(8),
      stage: "applied",
      stageChangedAt: daysAgo(8),
      followUpAt: daysAgo(1),
    })
    .returning();
  await db.insert(applicationEvents).values([
    { userId: user!.id, applicationId: external!.id, type: "created", body: "Added to your applications", createdAt: daysAgo(8) },
    { userId: user!.id, applicationId: external!.id, type: "sent", body: "Applied outside Applora", createdAt: daysAgo(8) },
  ]);
  await db
    .update(userJobs)
    .set({ status: "applied" })
    .where(and(eq(userJobs.userId, user!.id), eq(userJobs.jobId, helio!.id)));
  await db
    .update(userJobs)
    .set({ status: "applied" })
    .where(and(eq(userJobs.userId, user!.id), eq(userJobs.jobId, lumen!.id)));

  const [northwind] = await db.select().from(jobs).where(eq(jobs.externalId, "demo-northwind-frontend"));
  await db.insert(companyResearch).values({
    userId: user!.id,
    jobId: northwind!.id,
    companyName: "Northwind Labs",
    companyKey: normalizeCompany("Northwind Labs"),
    status: "ready",
    model: "sample data",
    sources: [{ title: "Sample report (demo data, not real research)", url: "https://northwind.test/about" }],
    report: {
      summary:
        "Sample report. Northwind Labs is a mid-sized, remote-first logistics analytics company with steady growth and a strong engineering culture. The role fits your React, TypeScript and design-system background closely.",
      whatTheyDo: "Builds route and warehouse analytics dashboards for logistics and delivery companies.",
      sizeAndStage: "About 180 employees, Series B (2025), remote-first with hubs in Lisbon and Singapore.",
      recentNews: ["2026-08: Launched a real-time fleet dashboard.", "2026-05: Opened an Asia-Pacific hub in Singapore."],
      cultureAndReviews: "Reviews praise async work, clear documentation and good managers. Some mention a busy release cadence.",
      salaryInsights: "Senior frontend roles at similar Series B companies pay roughly $80K–$120K for remote hires in Asia.",
      interviewProcess: "Recruiter call, take-home React exercise, technical review, then a values interview.",
      redFlags: [],
      strengths: ["Remote-first", "Modern React and TypeScript stack", "Invests in design systems"],
      recommendation: "strong_apply",
      recommendationReason: "Your design-system and performance work matches what the posting asks for.",
      tailoringTips: [
        "Lead with the dashboard rebuild that cut load time from 4.1s to 1.3s.",
        "Mention the Storybook component library used by five squads.",
        "Show accessibility work against WCAG 2.2.",
      ],
    },
  });

  return { created: true };
}

// Compares real paths, so it also works when the project folder has spaces in its name.
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const reset = process.argv.includes("--reset");
  const result = await seedDemo({ reset });
  console.log(
    result.created ? `Demo account ready: ${DEMO_EMAIL} / ${DEMO_PASSWORD}` : "Demo account already exists. Use --reset to recreate it.",
  );
  await pool.end();
  redis.disconnect();
}
