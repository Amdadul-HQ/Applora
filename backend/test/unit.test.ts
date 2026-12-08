import { describe, expect, it } from "vitest";
import { decryptJson, encryptJson } from "../src/lib/crypto.js";
import { scoreMatch } from "../src/lib/match.js";
import { annualize, convert, formatSalary, parseSalary } from "../src/lib/salary.js";
import { extractApplyEmail, normalizeCompany, tokenize } from "../src/lib/text.js";
import { parseRelativeDate } from "../src/services/search/types.js";

describe("parseSalary", () => {
  it("reads a dollar range per year", () => {
    expect(parseSalary("$120K–$150K a year")).toEqual({ min: 120000, max: 150000, currency: "USD", period: "year" });
  });
  it("reads taka per month", () => {
    expect(parseSalary("৳50,000 - 70,000 per month")).toEqual({ min: 50000, max: 70000, currency: "BDT", period: "month" });
  });
  it("reads hourly rates", () => {
    expect(parseSalary("$45-60/hour")).toMatchObject({ min: 45, max: 60, period: "hour" });
  });
  it("reads lakhs per annum", () => {
    expect(parseSalary("₹12 LPA")).toMatchObject({ min: 1200000, currency: "INR", period: "year" });
  });
  it("expands a shared K suffix", () => {
    expect(parseSalary("£50-70k per year")).toMatchObject({ min: 50000, max: 70000, currency: "GBP" });
  });
  it("ignores numbers that aren't pay", () => {
    expect(parseSalary("5 years of experience")).toBeNull();
    expect(parseSalary(null)).toBeNull();
  });
});

describe("salary helpers", () => {
  it("annualizes", () => {
    expect(annualize(5000, "month")).toBe(60000);
    expect(annualize(50, "hour")).toBe(104000);
  });
  it("converts with known rates and refuses unknown ones", () => {
    expect(convert(100, "USD", "USD")).toBe(100);
    expect(convert(1000, "EUR", "USD")).toBeCloseTo(1080);
    expect(convert(100, "XYZ", "USD")).toBeNull();
  });
  it("formats ranges in one notation", () => {
    expect(formatSalary(85000, 110000, "USD", "year")).toBe("$85K – $110K / year");
    expect(formatSalary(45, 60, "USD", "hour")).toBe("$45 – $60 / hour");
    expect(formatSalary(null, null, null, null)).toBeNull();
  });
});

describe("text helpers", () => {
  it("prefers a careers address", () => {
    expect(extractApplyEmail("Questions: info@acme.com. Send CV to careers@acme.com.")).toBe("careers@acme.com");
    expect(extractApplyEmail("no email here")).toBeNull();
    expect(extractApplyEmail("noreply@acme.com")).toBeNull();
  });
  it("treats developer and engineer as the same word", () => {
    expect(tokenize("React Developer")).toEqual(["react", "engineer"]);
    expect(tokenize("Front End Engineer")).toEqual(["frontend", "engineer"]);
  });
  it("normalizes company names", () => {
    expect(normalizeCompany("Acme Corp., Inc.")).toBe(normalizeCompany("ACME corp"));
  });
  it("parses relative dates", () => {
    const now = new Date("2026-10-23T00:00:00Z");
    expect(parseRelativeDate("3 days ago", now)?.toISOString()).toBe("2026-10-20T00:00:00.000Z");
    expect(parseRelativeDate("nonsense", now)).toBeNull();
  });
});

describe("scoreMatch", () => {
  const role = {
    title: "Frontend Engineer",
    keywords: ["react", "typescript"],
    location: "Dhaka",
    remoteOnly: false,
    minSalary: 40000,
    salaryCurrency: "USD",
  };
  const job = {
    title: "Senior Frontend Developer",
    description: "React and TypeScript, Next.js. Remote.",
    location: "Remote",
    remote: true,
    salaryMin: 60000,
    salaryMax: 80000,
    salaryPeriod: "year",
    salaryCurrency: "USD",
  };
  it("rates a close match highly", () => {
    const { score, reasons } = scoreMatch({ role, job, resumeText: "React TypeScript Next.js developer" });
    expect(score).toBeGreaterThanOrEqual(75);
    expect(reasons).toContain("Job title matches your role");
  });
  it("compares pay across currencies", () => {
    const lowPay = { ...job, salaryMin: 30000, salaryMax: 40000, salaryPeriod: "month", salaryCurrency: "BDT" };
    expect(scoreMatch({ role, job: lowPay }).reasons).toContain("Pays below your minimum");
  });
  it("rates an unrelated job low", () => {
    const other = { ...job, title: "Accountant", description: "Excel and bookkeeping" };
    expect(scoreMatch({ role, job: other }).score).toBeLessThan(40);
  });
});

describe("encryption", () => {
  it("round-trips and rejects tampering", () => {
    const sealed = encryptJson({ token: "secret" });
    expect(sealed).not.toContain("secret");
    expect(decryptJson(sealed)).toEqual({ token: "secret" });
    const parts = sealed.split(".");
    parts[3] = parts[3]!.slice(0, -2) + (parts[3]!.endsWith("A") ? "BB" : "AA");
    expect(() => decryptJson(parts.join("."))).toThrow();
  });
});

describe("simpleParsePost", async () => {
  const { simpleParsePost } = await import("../src/lib/postParse.js");
  it("reads a one-line Facebook-style post", () => {
    const p = simpleParsePost(
      "We're hiring a Frontend Developer (React + TypeScript)! Company: BrightPixel Ltd, Dhaka. Remote friendly. Salary: 70,000-90,000 BDT per month. Send your CV to careers@brightpixel.test",
    );
    expect(p.title).toBe("Frontend Developer (React + TypeScript)");
    expect(p.company).toBe("BrightPixel Ltd");
    expect(p.salaryText).toBe("70,000-90,000 BDT per month");
    expect(p.applyEmail).toBe("careers@brightpixel.test");
    expect(p.remote).toBe(true);
  });
  it("reads a multi-line post", () => {
    const p = simpleParsePost(
      "📢 HIRING: Graphic Designer\nJoin Craftly Studio\nLocation: Chattogram\nSalary 25k-35k a month\nApply: hr@craftly.test",
    );
    expect(p.title).toBe("Graphic Designer");
    expect(p.company).toBe("Craftly Studio");
    expect(p.location).toBe("Chattogram");
    expect(p.salaryText).toBe("25k-35k a month");
  });
});

describe("private address check", async () => {
  const { _isPrivateForTests: isPrivate } = await import("../src/lib/netGuard.js");
  it("flags internal addresses", () => {
    for (const ip of ["127.0.0.1", "10.0.0.5", "172.20.1.1", "192.168.1.9", "169.254.169.254", "::1", "fd00::1", "::ffff:10.0.0.1"])
      expect(isPrivate(ip)).toBe(true);
  });
  it("allows public addresses", () => {
    for (const ip of ["8.8.8.8", "142.250.72.14", "172.32.0.1", "2607:f8b0::1", "::ffff:8.8.8.8"]) expect(isPrivate(ip)).toBe(false);
  });
  it("sees through other spellings of internal addresses", () => {
    // Each of these got past the old string check.
    for (const ip of ["0:0:0:0:0:0:0:1", "::0001", "::ffff:7f00:1", "::ffff:a9fe:a9fe", "fe90::1", "febf::1", "64:ff9b::a9fe:a9fe"])
      expect(isPrivate(ip)).toBe(true);
  });
  it("refuses things that aren't addresses", () => {
    expect(isPrivate("not-an-ip")).toBe(true);
  });
});

describe("untrusted links and senders", async () => {
  const { safeEmail, safeHttpUrl } = await import("../src/lib/text.js");
  const { isFromFacebook } = await import("../src/services/facebook.js");
  it("keeps only http(s) links", () => {
    expect(safeHttpUrl("https://acme.test/jobs")).toBe("https://acme.test/jobs");
    for (const bad of ["javascript:alert(1)", "data:text/html,hi", "file:///etc/passwd", "acme.test/careers", ""])
      expect(safeHttpUrl(bad)).toBeNull();
  });
  it("keeps only well-formed email addresses", () => {
    expect(safeEmail(" Jobs@Acme.Test ")).toBe("jobs@acme.test");
    for (const bad of ["jobs@acme", "a b@acme.test", "jobs@acme.test\r\nBcc: x@evil.test", "not an email"])
      expect(safeEmail(bad)).toBeNull();
  });
  it("checks the real sender address, not the display name", () => {
    expect(isFromFacebook("Facebook <groupupdates@facebookmail.com>")).toBe(true);
    expect(isFromFacebook("notification@facebookmail.com")).toBe(true);
    expect(isFromFacebook("x@facebookmail.com.evil.org")).toBe(false);
    expect(isFromFacebook('"a@facebookmail.com" <evil@evil.tld>')).toBe(false);
    expect(isFromFacebook("promo@shop.test")).toBe(false);
  });
});

describe("extractDeadline", async () => {
  const { extractDeadline, isExpired } = await import("../src/lib/deadline.js");
  const posted = new Date("2026-10-20T08:00:00Z");
  const day = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;
  it("reads written dates after common cues", () => {
    expect(day(extractDeadline("Application deadline: 30 October 2026", posted))).toBe("2026-10-30");
    expect(day(extractDeadline("Apply by Nov 5, 2026.", posted))).toBe("2026-11-05");
    expect(day(extractDeadline("Last date of application: 2nd November", posted))).toBe("2026-11-02");
    expect(day(extractDeadline("Deadline - 15 Jan", posted))).toBe("2027-01-15");
  });
  it("reads numeric dates, day first", () => {
    expect(day(extractDeadline("Deadline: 30/10/2026", posted))).toBe("2026-10-30");
    expect(day(extractDeadline("Closing date 05.11.26", posted))).toBe("2026-11-05");
    expect(day(extractDeadline("Apply before 2026-11-10", posted))).toBe("2026-11-10");
  });
  it("handles 'apply within N days'", () => {
    expect(day(extractDeadline("Please apply within 7 days", posted))).toBe("2026-10-27");
  });
  it("returns null when there's no deadline", () => {
    expect(extractDeadline("We're hiring a React developer. Send CV to jobs@acme.test", posted)).toBeNull();
    expect(extractDeadline("Deadline: ASAP", posted)).toBeNull();
  });
  it("doesn't read a time as the year", () => {
    expect(day(extractDeadline("Deadline: 30 October 17:00 BST", posted))).toBe("2026-10-30");
    expect(day(extractDeadline("Apply by Nov 5 10am", posted))).toBe("2026-11-05");
    expect(day(extractDeadline("Deadline: 30 October 2026.", posted))).toBe("2026-10-30");
  });
  it("reads a weekday before the date and a date on the next line", () => {
    expect(day(extractDeadline("Deadline: Friday, 30 October 2026", posted))).toBe("2026-10-30");
    expect(day(extractDeadline("Deadline:\n30 Oct 2026", posted))).toBe("2026-10-30");
  });
  it("stays fast on hostile input", () => {
    const start = Date.now();
    extractDeadline("deadline" + "\n".repeat(20_000) + "x", posted);
    extractDeadline("deadline ".repeat(2_500), posted);
    extractApplyEmail("a".repeat(50_000));
    expect(Date.now() - start).toBeLessThan(200);
  });
  it("knows when a deadline has passed", () => {
    expect(isExpired(new Date("2026-10-01T23:59:59Z"), new Date("2026-10-02T00:00:00Z"))).toBe(true);
    expect(isExpired(null)).toBe(false);
  });
});

describe("post titles", async () => {
  const { simpleParsePost } = await import("../src/lib/postParse.js");
  it("drops the company from the title when it's written after 'at'", () => {
    const p = simpleParsePost("We're hiring a Frontend Engineer (React, TypeScript) at Shohoz Tech. Salary 90,000 BDT per month.");
    expect(p.company).toBe("Shohoz Tech");
    expect(p.title).toBe("Frontend Engineer (React, TypeScript)");
  });
});
