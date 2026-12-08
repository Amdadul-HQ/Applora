import { annualize, convert } from "./salary.js";
import { ABOVE_LEVEL, isSkill, LEVEL_WORDS, requiredLanguage } from "./skills.js";
import { tokenize } from "./text.js";

/**
 * Everyday words that appear in almost every job post and CV. Left in, they made an accountant's post look like a
 * "strong overlap" with a developer's CV.
 */
const COMMON_WORDS = new Set(
  `about above across after all also any apply based being best both build building business can candidate candidates
  care clear client clients communication company create day days deliver design detail develop development different
  do each environment etc every excellent good great help high highly ideal including into its join just know knowledge
  least level like looking make management manage manager more most must need new not offer one only opportunity other
  out over part people per plus position preferred problem problems product products professional provide quality
  requirements required responsibilities responsible role salary skills solutions some strong support take than their
  them they things through time tools under understanding use using very want way well what when where which while
  within working would written year years you'll we're ability able benefits bonus degree education full home hours
  office remote salary shift skill teams time type week weeks month months`.split(/\s+/),
);

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** True when `phrase` appears in `text` as whole words: "go" doesn't match "Google", "c++" still matches "C++". */
const hasPhrase = (text: string, phrase: string) => new RegExp(`(?<![\\p{L}\\p{N}])${escape(phrase)}(?![\\p{L}\\p{N}])`, "iu").test(text);

export type MatchInput = {
  role: {
    title: string;
    keywords: string[];
    location: string | null;
    remoteOnly: boolean;
    minSalary: number | null;
    salaryCurrency?: string | null;
  };
  job: {
    title: string;
    description: string;
    location: string | null;
    remote: boolean;
    salaryMin: number | null;
    salaryMax: number | null;
    salaryPeriod: string | null;
    salaryCurrency?: string | null;
  };
  resumeText?: string;
  /** The CV already split into words. Pass it when scoring many jobs against one CV. */
  resumeTokens?: Set<string>;
};

/**
 * Scores how well a job fits a role and resume, from 0 to 100.
 *
 * Title 35, role keywords 15, CV skills 30, location 10, salary 5, then penalties for a required spoken language the CV
 * doesn't show and for a level above the role (Staff, Principal, Lead...).
 *
 * The CV part compares the job's named skills (see lib/skills.ts) with the CV, not every word: long posts share dozens of
 * everyday words with any CV, which put almost every job at the top of the scale.
 */
export function scoreMatch({ role, job, resumeText, resumeTokens }: MatchInput): { score: number; reasons: string[] } {
  const reasons: string[] = [];
  const roleTitle = new Set(tokenize(role.title).filter((t) => !LEVEL_WORDS.has(t)));
  const jobTitle = new Set(tokenize(job.title).filter((t) => !LEVEL_WORDS.has(t)));
  const descTokens = new Set(tokenize(`${job.title} ${job.description}`));

  // Title: mostly whether the job has the role's words, partly whether it's about something else as well.
  // "Software Engineer" fits a "Software Engineer" job better than "Software Engineer - Python and K8s".
  let titleHits = 0;
  for (const t of roleTitle) if (jobTitle.has(t)) titleHits++;
  const titleRatio = roleTitle.size ? titleHits / roleTitle.size : 0;
  const precision = jobTitle.size ? titleHits / jobTitle.size : 0;
  let score = (titleRatio * 0.8 + precision * 0.2) * 35;
  if (titleRatio === 1) reasons.push("Job title matches your role");
  else if (titleRatio > 0) reasons.push("Job title partly matches your role");

  // CV skills: the share of the skills the post names that appear in the CV.
  const resume = resumeTokens ?? (resumeText ? new Set(tokenize(resumeText)) : null);
  let skillFit: number | null = null;
  if (resume) {
    const jobSkills = [...descTokens].filter(isSkill);
    if (jobSkills.length > 0) {
      const have = jobSkills.filter((t) => resume.has(t));
      const missing = jobSkills.filter((t) => !resume.has(t));
      // Having about two thirds of what a post lists is a full match: posts list nice-to-haves too. Counting at least 3
      // keeps a post that names one skill from being a "perfect" match on that one word.
      skillFit = Math.min(1, have.length / Math.max(3, jobSkills.length) / 0.65);
      if (skillFit >= 0.6) reasons.push(`Your CV has ${have.length} of ${jobSkills.length} skills it lists (${have.slice(0, 4).join(", ")})`);
      else if (have.length > 0) reasons.push(`Your CV has ${have.length} of ${jobSkills.length} skills it lists; missing ${missing.slice(0, 3).join(", ")}`);
      else reasons.push(`None of the skills it lists are on your CV (${missing.slice(0, 3).join(", ")})`);
    } else {
      // No named skills (a short or non-technical post): fall back to distinctive shared words.
      const words = [...descTokens].filter((t) => t.length > 2 && !COMMON_WORDS.has(t) && !/^\d+$/.test(t));
      const overlap = words.filter((t) => resume.has(t));
      skillFit = overlap.length < 3 ? 0 : Math.min(1, overlap.length / Math.max(25, words.length * 0.5));
      if (skillFit >= 0.5) reasons.push("Strong overlap with your CV");
      else if (skillFit >= 0.25) reasons.push("Some overlap with your CV");
    }
    score += skillFit * 30;
  } else {
    score += 15;
  }

  const keywords = role.keywords.map((k) => k.toLowerCase().trim()).filter(Boolean);
  if (keywords.length) {
    const hay = `${job.title} ${job.description}`;
    const hits = keywords.filter((k) => hasPhrase(hay, k));
    score += (hits.length / keywords.length) * 15;
    if (hits.length) reasons.push(`Mentions ${hits.slice(0, 4).join(", ")}`);
  } else {
    // No keywords on the role: the CV's skills stand in for them, or half marks without a CV.
    score += skillFit !== null ? skillFit * 15 : 7;
  }

  // A fluent spoken language the CV doesn't mention is a hard requirement most applicants can't meet.
  const language = requiredLanguage(`${job.title}\n${job.description}`);
  if (language && !(resume?.has(language) ?? false)) {
    score -= 25;
    reasons.push(`Needs fluent ${language[0]!.toUpperCase()}${language.slice(1)}`);
  }

  // Staff, Principal, Lead and similar titles when the role doesn't ask for that level.
  const above = ABOVE_LEVEL.exec(job.title);
  if (above && !ABOVE_LEVEL.test(role.title)) {
    score -= 8;
    reasons.push(`${above[1]![0]!.toUpperCase()}${above[1]!.slice(1).toLowerCase()} level, above your role`);
  }

  if (role.remoteOnly) {
    if (job.remote) {
      score += 10;
      reasons.push("Remote");
    }
  } else if (role.location && job.location) {
    // Whole place names, so "New York" doesn't match "New Delhi" and "Dhaka" matches "Dhaka, Bangladesh".
    const wanted = role.location
      .split(",")
      .map((p) => p.trim())
      .filter((p) => p.length > 1);
    if (wanted.some((p) => hasPhrase(job.location!, p))) {
      score += 10;
      reasons.push(`In ${job.location}`);
    } else if (job.remote) {
      score += 7;
      reasons.push("Remote");
    }
  } else {
    score += 7;
  }

  if (role.minSalary) {
    const yearly = annualize(job.salaryMax ?? job.salaryMin, job.salaryPeriod);
    const top = yearly === null ? null : convert(yearly, job.salaryCurrency ?? role.salaryCurrency ?? null, role.salaryCurrency ?? "USD");
    if (top !== null && top >= role.minSalary) {
      score += 5;
      reasons.push("Pays at or above your minimum");
    } else if (top !== null) {
      reasons.push("Pays below your minimum");
      score -= 10;
    } else {
      score += 2;
    }
  } else {
    score += 5;
  }

  return { score: Math.max(0, Math.min(100, Math.round(score))), reasons };
}
