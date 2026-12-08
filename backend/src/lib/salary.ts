export type SalaryPeriod = "year" | "month" | "week" | "day" | "hour";

export type ParsedSalary = {
  min: number | null;
  max: number | null;
  currency: string | null;
  period: SalaryPeriod | null;
};

/**
 * Salary parsing. A post mentions many numbers ("3 engineers", "5 years", "20 days leave", phone numbers), so each
 * amount is judged in its context: a currency next to it, a salary word before it, a period after it, and words that
 * rule it out. Fixtures in test/salary.test.ts hold the real-world cases this has to get right.
 */

const CODES = "USD|GBP|EUR|INR|BDT|CAD|AUD|AED|SGD|PKR|NZD|CHF|HKD|LKR|NPR|ZAR|BRL|MXN|PLN";

/** Every way a currency is written. Longer forms come first, so "US$" and "AUD $" aren't read as a bare "$". */
const CUR = String.raw`(?:(?:${CODES})\s?\$|US\$|CA\$|C\$|AU\$|A\$|NZ\$|HK\$|S\$|\$|£|€|₹|৳|\b(?:${CODES})\b|\bRs\.?|\bTk\.?|\btaka\b|\brupees?\b|\bDhs?\b)`;
const CUR_AT_END = new RegExp(`(${CUR})\\s?$`, "i");
const CUR_AT_START = new RegExp(`^\\s?(${CUR})`, "i");
const CUR_ANYWHERE = new RegExp(CUR, "i");

function currencyOf(token: string): string | null {
  const t = token.replace(/\s+/g, "").toUpperCase();
  const code = t.match(new RegExp(`^(${CODES})`))?.[1];
  if (code) return code;
  const symbols: Record<string, string> = {
    US$: "USD",
    CA$: "CAD",
    C$: "CAD",
    AU$: "AUD",
    A$: "AUD",
    NZ$: "NZD",
    HK$: "HKD",
    S$: "SGD",
    $: "USD",
    "£": "GBP",
    "€": "EUR",
    "₹": "INR",
    "৳": "BDT",
  };
  if (symbols[t]) return symbols[t]!;
  if (/^RS\.?$|^RUPEES?$/.test(t)) return "INR";
  if (/^TK\.?$|^TAKA$/.test(t)) return "BDT";
  if (/^DHS?$/.test(t)) return "AED";
  return null;
}

/** An amount: "120,000", "55.000", "4000", "12.5", with an optional "k", "m" or lakh suffix. */
/** "55.000" is European for 55,000. */
const AMOUNT = /(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d{1,3}(?:\.\d{3})+(?![\d.,])|\d+(?:\.\d+)?)(?:\s?(k|m|mn|lpa|lakhs?|lacs?|l)\b)?/gi;
const RANGE_GAP = new RegExp(`^\\s*(?:${CUR})?\\s*(?:-|–|—|~|to)\\s*(?:${CUR})?\\s*$`, "i");

/** Words after a number that mean it isn't money: "5 years", "20 days leave", "500 colleagues", "40 hours a week". */
const NOT_MONEY_AFTER =
  /^\s*\+?\s*(?:years?|yrs?|months? (?:of|experience)|days?|weeks? (?:of|notice)|hours? (?:a|per) week|people|persons?|colleagues|employees|staff|engineers|developers|members|positions?|openings?|vacanc|seats?|candidates|countries|offices|cities|projects|clients|users|customers|downloads|followers|%|percent|x\b|st\b|nd\b|rd\b|th\b)/i;
/** Words before a number that mean it's a phone number or similar. */
const NOT_MONEY_BEFORE = /(?:call|phone|mobile|cell|whatsapp|tel|contact|hotline|ext|room|floor|house|road|sector|block|\+)\s*[:.#-]?\s*$/i;
const SALARY_CUE =
  /\b(?:salary|salaries|pay|paying|pays|compensation|stipend|ctc|package|remuneration|wages?|rate|budget|earn|earning|income|ote|base)\b[^.\n]{0,30}$/i;

const PERIOD_AFTER =
  /^[^.\n\d]{0,18}?(?:\b(?:per|a|an|each|every)\s+|\/\s?)(hour|hr|day|week|wk|month|mo|year|yr|annum)\b|^[^.\n\d]{0,10}?\b(hourly|daily|weekly|monthly|annually|annual|yearly|p\.\s?a\.?|pa|lpa)\b/i;
const PERIOD_BEFORE = /\b(hourly|daily|weekly|monthly|annual|yearly)\b[^.\n\d]{0,25}$/i;

function periodWord(w: string): SalaryPeriod | null {
  const t = w.toLowerCase().replace(/[\s.]/g, "");
  if (/^(hour|hr|hourly)$/.test(t)) return "hour";
  if (/^(day|daily)$/.test(t)) return "day";
  if (/^(week|wk|weekly)$/.test(t)) return "week";
  if (/^(month|mo|monthly)$/.test(t)) return "month";
  if (/^(year|yr|annum|annually|annual|yearly|pa|lpa)$/.test(t)) return "year";
  return null;
}

/** Biggest amount accepted. Anything larger is a phone number, an ID or a valuation, and wouldn't fit the database column. */
const MAX_AMOUNT = 100_000_000;

function toNumber(raw: string, suffix: string | undefined): number | null {
  const n = Number(/^\d{1,3}(\.\d{3})+$/.test(raw) ? raw.replace(/\./g, "") : raw.replace(/,/g, ""));
  if (!Number.isFinite(n) || n <= 0) return null;
  const s = (suffix ?? "").toLowerCase();
  const v = s === "k" ? n * 1_000 : s === "m" || s === "mn" ? n * 1_000_000 : /^(l|lpa|lakhs?|lacs?)$/.test(s) ? n * 100_000 : n;
  return v <= MAX_AMOUNT ? Math.round(v) : null;
}

type Piece = { start: number; end: number; value: number; suffix: string; currency: string | null };

/** Where a currency is used mostly for monthly pay, an amount with no period is read as monthly. */
const MONTHLY_BY_DEFAULT = new Set(["BDT", "PKR", "NPR", "LKR"]);

function defaultPeriod(min: number, currency: string | null): SalaryPeriod | null {
  if (currency && MONTHLY_BY_DEFAULT.has(currency)) return min >= 1_000_000 ? "year" : "month";
  if (currency === "INR") return min >= 200_000 ? "year" : "month";
  return min >= 10_000 ? "year" : null;
}

/** Parses salary text like "$120K–$150K a year", "৳50,000 - 70,000 per month", "₹12 LPA" or a whole job post. */
export function parseSalary(text: string | null | undefined): ParsedSalary | null {
  if (!text) return null;
  text = text.slice(0, 20_000);

  const pieces: Piece[] = [];
  for (const m of text.matchAll(AMOUNT)) {
    const start = m.index!;
    const end = start + m[0].length;
    // Skip digits glued to letters or other digits ("A4", "v2", "COVID19").
    if (/[a-z0-9]$/i.test(text.slice(Math.max(0, start - 1), start))) continue;
    const value = toNumber(m[1]!, m[2]);
    if (value === null) continue;
    const before = text.slice(Math.max(0, start - 8), start);
    const after = text.slice(end, end + 8);
    const cur = CUR_AT_END.exec(before)?.[1] ?? CUR_AT_START.exec(after)?.[1] ?? null;
    pieces.push({ start, end, value, suffix: (m[2] ?? "").toLowerCase(), currency: cur ? currencyOf(cur) : null });
  }

  type Candidate = { min: number; max: number | null; currency: string | null; period: SalaryPeriod | null; strong: boolean };
  const candidates: Candidate[] = [];
  for (let i = 0; i < pieces.length; i++) {
    const a = pieces[i]!;
    const b = pieces[i + 1];
    const isRange = b !== undefined && RANGE_GAP.test(text.slice(a.end, b.start));
    const last = isRange ? b! : a;
    if (isRange) i++;

    const before = text.slice(Math.max(0, a.start - 45), a.start);
    const after = text.slice(last.end, last.end + 45);
    if (NOT_MONEY_AFTER.test(after) || NOT_MONEY_BEFORE.test(before)) continue;

    let currency = a.currency ?? last.currency;
    const cue = SALARY_CUE.test(before);
    const pm = PERIOD_AFTER.exec(after);
    let period = pm ? periodWord(pm[1] ?? pm[2]!) : null;
    period ??= PERIOD_BEFORE.exec(before) ? periodWord(PERIOD_BEFORE.exec(before)![1]!) : null;
    if (/^(lpa)$/.test(a.suffix) || /^(lpa)$/.test(last.suffix)) period = "year";

    // A number counts as pay only with a currency, or with a salary word and a period or a realistic size.
    if (!currency && !(cue && (period || a.value >= 1000))) continue;
    // "Salary: 60,000-80,000 a month (BDT)": a currency written a little way off.
    if (!currency && cue) {
      const near = CUR_ANYWHERE.exec(after.slice(0, 30)) ?? CUR_AT_END.exec(before);
      currency = near ? currencyOf(near[0].trim()) : null;
    }

    let min = a.value;
    let max: number | null = isRange ? b!.value : null;
    // "50-70K" and "5-7 LPA": the suffix on the second number applies to both.
    if (max !== null && !a.suffix && last.suffix && min < 1000) min = toNumber(String(min), last.suffix) ?? min;
    if (max !== null && max < min) [min, max] = [max, min];
    // A range that spans more than 20x is two unrelated numbers.
    if (max !== null && max > min * 20) max = null;
    if (max === min) max = null;
    candidates.push({ min, max, currency, period, strong: Boolean(currency && (cue || period)) });
  }
  if (candidates.length === 0) return null;

  const best = candidates.find((c) => c.strong) ?? candidates.find((c) => c.currency) ?? candidates[0]!;
  return { min: best.min, max: best.max, currency: best.currency, period: best.period ?? defaultPeriod(best.min, best.currency) };
}

const PERIOD_TO_YEAR: Record<SalaryPeriod, number> = { year: 1, month: 12, week: 52, day: 260, hour: 2080 };

/** Converts an amount to a yearly figure so roles with a minimum salary can be compared. */
export function annualize(amount: number | null, period: string | null): number | null {
  if (amount === null) return null;
  const factor = PERIOD_TO_YEAR[(period ?? "year") as SalaryPeriod] ?? 1;
  return amount * factor;
}

/** Rough rates to USD, only used to compare a posting's pay with the user's minimum. */
const USD_RATE: Record<string, number> = {
  USD: 1,
  EUR: 1.08,
  GBP: 1.27,
  CHF: 1.13,
  CAD: 0.73,
  AUD: 0.66,
  NZD: 0.6,
  SGD: 0.74,
  AED: 0.27,
  INR: 0.012,
  BDT: 0.0083,
  PKR: 0.0036,
  LKR: 0.0033,
  NPR: 0.0075,
  ZAR: 0.055,
  BRL: 0.18,
  MXN: 0.055,
  PLN: 0.25,
};

/** Converts between currencies with approximate rates. Returns null when a rate is unknown. */
export function convert(amount: number, from: string | null, to: string | null): number | null {
  const f = (from ?? "USD").toUpperCase();
  const t = (to ?? "USD").toUpperCase();
  if (f === t) return amount;
  const a = USD_RATE[f];
  const b = USD_RATE[t];
  return a && b ? (amount * a) / b : null;
}

export function formatSalary(min: number | null, max: number | null, currency: string | null, period: string | null) {
  if (min === null && max === null) return null;
  // One notation for both ends, so a range never reads "$85,000 – $110K".
  const compact = Math.max(min ?? 0, max ?? 0) >= 100_000;
  const fmt = (n: number) =>
    new Intl.NumberFormat("en-US", {
      style: currency ? "currency" : "decimal",
      currency: currency ?? undefined,
      minimumFractionDigits: 0,
      maximumFractionDigits: compact ? 1 : 0,
      notation: compact ? "compact" : "standard",
    }).format(n);
  const range = min !== null && max !== null && max !== min ? `${fmt(min)} – ${fmt(max)}` : fmt((min ?? max)!);
  return period ? `${range} / ${period}` : range;
}
