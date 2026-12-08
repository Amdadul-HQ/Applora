import { extractDeadline } from "./deadline.js";
import { extractApplyEmail } from "./text.js";

/** Best-effort reading of a pasted hiring post when AI is unavailable. The user reviews the result. */
export function simpleParsePost(text: string) {
  const firstLine =
    text
      .split("\n")
      .map((l) => l.trim())
      .find(Boolean) ?? "";
  const firstSentence = firstLine.split(/(?<=[!?.])\s|\s[-–|]\s/)[0] ?? firstLine;
  const title = firstSentence
    .replace(/^[^\w(]+/, "")
    .replace(/^(we('|’)?re|we are|now|urgently)?\s*(now\s+)?hiring\s*[:!\-–]*\s*(for\s+)?(an?\s+)?/i, "")
    .replace(/[!.]+$/, "")
    .trim()
    .slice(0, 120);

  const company =
    /\b(?:company|organi[sz]ation|employer)\s*[:\-–]\s*([A-Z][\w&.'\- ]{1,50}?)(?=\s*[,.;\n|]|\s+(?:is|in|at)\b|$)/i
      .exec(text)?.[1]
      ?.trim() ??
    /(?:\b[Aa]t|@|\b[Jj]oin(?:\s+us\s+at)?)[ ]+([A-Z][\w&'-]*(?:[ ]+[A-Z][\w&'-]*){0,3})(?=[\s,.!;]|$)/.exec(text)?.[1]?.trim() ??
    "";

  // "Frontend Engineer at Shohoz Tech" reads better as just the job title.
  const cleanTitle = company
    ? title.replace(new RegExp(`\\s+(?:at|@|-|–|\\|)\\s+${company.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}.*$`, "i"), "").trim()
    : title;

  const location =
    /\b(?:location|based in|office in|job location)\s*[:\-–]?\s*([A-Z][\w .'-]{1,40}?)(?=\s*[,.;\n|]|$)/i.exec(text)?.[1]?.trim() ?? null;

  const money = "(?:[$£€₹৳]\\s?)?\\d[\\d,.]*\\s?[kK]?";
  const salaryRe = new RegExp(
    `${money}(?:\\s?(?:-|–|to)\\s?${money})?(?:\\s?(?:BDT|USD|INR|GBP|EUR|AED|taka|tk|lpa))?(?:\\s?(?:per|a|an|\\/)\\s?(?:month|year|hour|annum|week|mo|yr|hr))`,
    "i",
  );
  const labelled = /\b(?:salary|pay|compensation|ctc)\s*[:\-–]?\s*([^\n.;]{2,60}\d[^\n.;]{0,40})/i.exec(text)?.[1];
  const salaryText = (salaryRe.exec(labelled ?? text)?.[0] ?? labelled ?? null)?.trim() ?? null;

  return {
    isJobPost: /hiring|vacanc|job|position|opening|apply|send (your )?(cv|resume)/i.test(text),
    title: cleanTitle,
    company,
    location,
    remote: /\bremote|work from home|wfh\b/i.test(text),
    description: text,
    applyEmail: extractApplyEmail(text),
    applyUrl: /https?:\/\/[^\s)]+/.exec(text)?.[0] ?? null,
    salaryText,
    deadline: extractDeadline(text)?.toISOString().slice(0, 10) ?? null,
  };
}

const HIRING =
  /\b(hiring|we(?:'re| are) looking for|vacanc(?:y|ies)|job\s+(?:opening|opportunity|circular|vacancy)|position\s+(?:open|available)|now\s+recruiting|apply\s+now|send\s+(?:your\s+)?(?:cv|resume)|join\s+our\s+team|career\s+opportunity)\b/i;
const NOT_HIRING =
  /\b(?:not|no longer|aren'?t|are not|isn'?t|stopped|never)\s+(?:\w+\s+){0,2}(?:hiring|recruiting|looking for)\b|\bhiring\s+(?:freeze|is (?:closed|paused))\b|\b(?:position|role|vacancy)\s+(?:has been\s+|is\s+)?(?:filled|closed)\b/i;

/** True for a post that reads like a job opening, and not one saying hiring has stopped or isn't happening. */
export const looksLikeHiringPost = (text: string) => HIRING.test(text) && !NOT_HIRING.test(text);
