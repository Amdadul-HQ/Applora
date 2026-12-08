import { describe, expect, it } from "vitest";
import { parseSalary } from "../src/lib/salary.js";

/**
 * Real-world salary wording. Each row is [input, expected]. `null` means "no salary here".
 * Add a row whenever a posting is read wrongly, then fix the parser until the table passes.
 */
const FIXTURES: [string, ReturnType<typeof parseSalary>][] = [
  // Plain salary text, as providers give it
  ["$120K–$150K a year", { min: 120000, max: 150000, currency: "USD", period: "year" }],
  ["US$120K a year", { min: 120000, max: null, currency: "USD", period: "year" }],
  ["AUD $90,000 - $110,000 per year", { min: 90000, max: 110000, currency: "AUD", period: "year" }],
  ["CA$85,000 to CA$95,000 a year", { min: 85000, max: 95000, currency: "CAD", period: "year" }],
  ["HK$30,000 per month", { min: 30000, max: null, currency: "HKD", period: "month" }],
  ["S$6,000 - 8,000 monthly", { min: 6000, max: 8000, currency: "SGD", period: "month" }],
  ["$800 - $1,200 per week", { min: 800, max: 1200, currency: "USD", period: "week" }],
  ["$45-60/hour", { min: 45, max: 60, currency: "USD", period: "hour" }],
  ["£50-70k per year", { min: 50000, max: 70000, currency: "GBP", period: "year" }],
  ["€55.000 – €65.000", { min: 55000, max: 65000, currency: "EUR", period: "year" }],
  ["12.5k a month, €", null], // currency not next to the amount and no salary word
  ["₹12 LPA", { min: 1200000, max: null, currency: "INR", period: "year" }],
  ["₹8-12 LPA", { min: 800000, max: 1200000, currency: "INR", period: "year" }],
  ["৳50,000 - 70,000 per month", { min: 50000, max: 70000, currency: "BDT", period: "month" }],
  ["৳50,000 - 70,000", { min: 50000, max: 70000, currency: "BDT", period: "month" }],
  ["Tk. 35,000/month", { min: 35000, max: null, currency: "BDT", period: "month" }],
  ["AED 15,000 per month", { min: 15000, max: null, currency: "AED", period: "month" }],

  // Whole posts, where other numbers come first
  ["We need 3 engineers with 5 years experience. Salary $4000 per month", { min: 4000, max: null, currency: "USD", period: "month" }],
  ["0-2 years experience. Salary 25,000-35,000 BDT", { min: 25000, max: 35000, currency: "BDT", period: "month" }],
  ["Hiring! $80k. Call +8801712345678", { min: 80000, max: null, currency: "USD", period: "year" }],
  ["Join 500 colleagues. 20 days annual leave.", null],
  ["We raised $2,500M in our Series C. Pay: $140k-$160k a year", { min: 140000, max: 160000, currency: "USD", period: "year" }],
  ["Monthly salary: 60,000 - 80,000 (BDT). 2 positions.", { min: 60000, max: 80000, currency: "BDT", period: "month" }],
  ["Work 40 hours per week. Rate $35 per hour", { min: 35, max: null, currency: "USD", period: "hour" }],
  ["Salary negotiable. Office at House 12, Road 5, Dhanmondi.", null],
  ["5 years of experience", null],
  ["Call 01712-345678 for details", null],
  ["Founded in 2015, we have 250 employees in 12 countries.", null],
];

describe("salary fixtures", () => {
  it.each(FIXTURES)("%s", (input, expected) => {
    expect(parseSalary(input)).toEqual(expected);
  });
  it("never returns a number too big for the database", () => {
    for (const t of ["$9999999999 a year", "Salary 12345678901234 BDT", "$80k. ID 99999999999999"]) {
      const r = parseSalary(t);
      expect(Math.max(r?.min ?? 0, r?.max ?? 0)).toBeLessThanOrEqual(100_000_000);
    }
  });
});
