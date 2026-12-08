import { describe, expect, it } from "vitest";
import { scoreMatch } from "../src/lib/match.js";
import { isSkill, requiredLanguage } from "../src/lib/skills.js";

const role = { title: "Software Engineer", keywords: [], location: null, remoteOnly: false, minSalary: null };
const cv = "Full-stack engineer. TypeScript, JavaScript, Node.js, NestJS, React, Next.js, PostgreSQL, Docker, AWS. Built REST APIs.";
// Long posts share many everyday words with any CV. These two differ only in the skills they name.
const filler =
  "You will work across teams on our platform and systems, build projects end to end, and own engineering quality. We value communication, ownership and a global, remote-first culture with strong technical standards. ";
const job = (title: string, skills: string, extra = "") => ({
  title,
  description: `${filler.repeat(4)}You'll use ${skills}. ${extra}`,
  location: "Remote",
  remote: true,
  salaryMin: null,
  salaryMax: null,
  salaryPeriod: null,
});

describe("scoreMatch spreads jobs by skills, not shared everyday words", () => {
  it("scores a job using the CV's stack well above one using another stack", () => {
    const fit = scoreMatch({ role, job: job("Software Engineer", "TypeScript, React, Node.js, PostgreSQL and Docker"), resumeText: cv });
    const other = scoreMatch({ role, job: job("Software Engineer", "Java, Spring-Boot, Kafka, Oracle and Kubernetes"), resumeText: cv });
    expect(fit.score).toBeGreaterThanOrEqual(85);
    expect(other.score).toBeLessThanOrEqual(65);
    expect(fit.score - other.score).toBeGreaterThanOrEqual(25);
    expect(fit.reasons.join()).toMatch(/Your CV has 5 of 5 skills/);
    expect(other.reasons.join()).toMatch(/None of the skills it lists are on your CV/);
  });

  it("marks down a fluent-language requirement the CV doesn't show", () => {
    const base = job("Software Engineer", "TypeScript, React and Node.js");
    const japanese = job("Software Engineer", "TypeScript, React and Node.js", "Japanese (JLPT N1) required.");
    const a = scoreMatch({ role, job: base, resumeText: cv });
    const b = scoreMatch({ role, job: japanese, resumeText: cv });
    expect(a.score - b.score).toBe(25);
    expect(b.reasons).toContain("Needs fluent Japanese");
    expect(scoreMatch({ role, job: japanese, resumeText: `${cv} Japanese (JLPT N1).` }).reasons).not.toContain("Needs fluent Japanese");
  });

  it("marks down a level above the role, but not 'Senior'", () => {
    const plain = scoreMatch({ role, job: job("Software Engineer", "TypeScript and React"), resumeText: cv }).score;
    expect(scoreMatch({ role, job: job("Senior Software Engineer", "TypeScript and React"), resumeText: cv }).score).toBe(plain);
    const staff = scoreMatch({ role, job: job("Staff Software Engineer", "TypeScript and React"), resumeText: cv });
    expect(staff.score).toBeLessThan(plain);
    expect(staff.reasons).toContain("Staff level, above your role");
    expect(scoreMatch({ role: { ...role, title: "Staff Engineer" }, job: job("Staff Software Engineer", "TypeScript"), resumeText: cv }).reasons.join()).not.toMatch(/above your role/);
  });

  it("prefers an exact title to one about something more", () => {
    const exact = scoreMatch({ role, job: job("Software Engineer", "TypeScript and React"), resumeText: cv }).score;
    const narrower = scoreMatch({ role, job: job("Software Engineer - Embedded Graphics Drivers", "TypeScript and React"), resumeText: cv }).score;
    expect(exact).toBeGreaterThan(narrower);
  });
});

describe("requiredLanguage", () => {
  it("finds fluency requirements", () => {
    expect(requiredLanguage("JLPT N1 fluent")).toBe("japanese");
    expect(requiredLanguage("You are fluent in German and English.")).toBe("german");
    expect(requiredLanguage("Native French speaker")).toBe("french");
    expect(requiredLanguage("Spanish: C1 level")).toBe("spanish");
  });
  it("ignores mentions that aren't requirements", () => {
    expect(requiredLanguage("You'll support our German customers.")).toBeNull();
    expect(requiredLanguage("Fluent English required; fluent Japanese is a plus.")).toBeNull();
    expect(requiredLanguage("Fluent English.")).toBeNull();
  });
});

describe("isSkill", () => {
  it("knows tools and leaves everyday words out", () => {
    for (const s of ["typescript", "react", "node.js", "postgresql", "figma", "quickbooks", "c++", "some.js"]) expect(isSkill(s)).toBe(true);
    for (const w of ["go", "rest", "excel", "spark", "teams", "platform", "systems"]) expect(isSkill(w)).toBe(false);
  });
});
