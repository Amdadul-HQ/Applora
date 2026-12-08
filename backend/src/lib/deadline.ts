/**
 * Finds the application deadline in a job post, such as
 * "Deadline: 30 October 2026", "Apply by 30/10/2026", "Last date of application: Nov 5"
 * or "Apply within 7 days". Returns a date at the end of that day (UTC), or null.
 */
const MONTHS: Record<string, number> = {
  jan: 0,
  january: 0,
  feb: 1,
  february: 1,
  mar: 2,
  march: 2,
  apr: 3,
  april: 3,
  may: 4,
  jun: 5,
  june: 5,
  jul: 6,
  july: 6,
  aug: 7,
  august: 7,
  sep: 8,
  sept: 8,
  september: 8,
  oct: 9,
  october: 9,
  nov: 10,
  november: 10,
  dec: 11,
  december: 11,
};

const CUES =
  "(?:application\\s+)?deadline|last\\s+date(?:\\s+(?:of|for)\\s+(?:application|applying|submission))?(?:\\s+to\\s+apply)?|apply\\s+(?:by|before|until|till)|closing\\s+date|closes?\\s+on|valid\\s+(?:till|until)|submit\\s+(?:by|before)|applications?\\s+close";

const endOfDay = (y: number, m: number, d: number) => {
  const dt = new Date(Date.UTC(y, m, d, 23, 59, 59));
  return dt.getUTCMonth() === m && dt.getUTCDate() === d ? dt : null;
};

const fullYear = (y: number) => (y < 100 ? 2000 + y : y);

/** An optional year after a day and month: 4 or 2 digits, but not the start of a time such as "17:00", "17.00" or "10am". */
const YEAR = String.raw`(?: (\d{4}|\d{2})(?!\d|:|\.\d| ?[ap]\.?m\b))?`;

/** Parses one date written in common job-post formats. Years can be missing; the next matching date after `ref` is used. */
export function parseLooseDate(raw: string, ref: Date, monthFirst = false): Date | null {
  const s = raw
    .trim()
    .toLowerCase()
    .replace(/(\d)(st|nd|rd|th)\b/g, "$1")
    .replace(/,/g, " ")
    .replace(/\s+/g, " ")
    // "Friday, 30 October 2026" and "Fri 30 Oct"
    .replace(/^(?:mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)(?:day|nesday|sday|urday)?\.? /, "");
  let m: RegExpMatchArray | null;

  // 2026-10-30
  if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) return endOfDay(+m[1]!, +m[2]! - 1, +m[3]!);
  // 30/10/2026, 30-10-26, 30.10.2026: day first, as in South Asia and Europe. US postings write the month first.
  if ((m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/))) {
    let d = +m[1]!,
      mo = +m[2]!;
    if (monthFirst && d <= 12) [d, mo] = [mo, d];
    else if (mo > 12 && d <= 12) [d, mo] = [mo, d]; // 10/30/2026 is unambiguous
    return endOfDay(fullYear(+m[3]!), mo - 1, d);
  }
  // 30 October 2026, 30 Oct
  if ((m = s.match(new RegExp(`^(\\d{1,2}) ([a-z]{3,9})\\.?${YEAR}`))) && MONTHS[m[2]!] !== undefined) {
    return withYear(+m[1]!, MONTHS[m[2]!]!, m[3] ? fullYear(+m[3]) : null, ref);
  }
  // October 30, 2026, Oct 30
  if ((m = s.match(new RegExp(`^([a-z]{3,9})\\.? (\\d{1,2})${YEAR}`))) && MONTHS[m[1]!] !== undefined) {
    return withYear(+m[2]!, MONTHS[m[1]!]!, m[3] ? fullYear(+m[3]) : null, ref);
  }
  return null;
}

function withYear(d: number, mo: number, year: number | null, ref: Date): Date | null {
  if (year) return endOfDay(year, mo, d);
  // No year given: use the posting year, or next year if that date had already passed when it was posted.
  const thisYear = endOfDay(ref.getUTCFullYear(), mo, d);
  if (thisYear && thisYear.getTime() >= ref.getTime() - 86_400_000) return thisYear;
  return endOfDay(ref.getUTCFullYear() + 1, mo, d);
}

/** Longest text searched for a deadline. Real cues sit near the top of a post; the cap also bounds the work per post. */
const MAX_TEXT = 20_000;
const CUE_RE = new RegExp(`(?:${CUES})`, "gi");

/**
 * The words after a cue, with "is", "on", "date", a colon or dash stripped. Each step is anchored and
 * linear, so a post full of line breaks can't make it slow (a single regex with stacked \\s* took minutes).
 */
function afterCue(text: string, from: number): string {
  return (
    text
      .slice(from, from + 120)
      .replace(/^\s+/, "")
      .replace(/^(?:is|on|date)\b/i, "")
      .replace(/^\s+/, "")
      .replace(/^[:\-–]/, "")
      .replace(/^\s+/, "")
      .match(/^[^\n;|]{4,40}/)?.[0] ?? ""
  );
}

/** Countries that write numeric dates month first (11/05/2026 is 5 November). */
export const MONTH_FIRST_COUNTRIES = new Set(["us", "ph", "fm", "pw", "mh"]);

export function extractDeadline(
  text: string | null | undefined,
  postedAt: Date = new Date(),
  opts: { monthFirst?: boolean } = {},
): Date | null {
  if (!text) return null;
  text = text.slice(0, MAX_TEXT);
  const within = /apply\s+within\s+(\d{1,3})\s+days?/i.exec(text);
  for (const m of text.matchAll(CUE_RE)) {
    const candidate = afterCue(text, m.index! + m[0].length);
    const parsed = candidate ? parseLooseDate(candidate, postedAt, opts.monthFirst) : null;
    if (parsed) return parsed;
  }
  if (within) {
    const d = new Date(postedAt.getTime() + Number(within[1]) * 86_400_000);
    return endOfDay(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  }
  return null;
}

export const isExpired = (deadline: Date | null | undefined, now = new Date()) => Boolean(deadline && deadline.getTime() < now.getTime());
