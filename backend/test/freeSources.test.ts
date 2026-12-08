import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { redis } from "../src/queues.js";
import { himalayasProvider, htmlToText, jobicyProvider, openToCountry, titleMatches } from "../src/services/search/free.js";

const q = { title: "Software Engineer", keywords: ["react"], location: null, country: "bd", remoteOnly: false };

describe("openToCountry", () => {
  it("accepts worldwide, the country by name, and its region", () => {
    expect(openToCountry("", "bd")).toBe(true);
    expect(openToCountry("Anywhere", "bd")).toBe(true);
    expect(openToCountry("India, Bangladesh, Pakistan", "bd")).toBe(true);
    expect(openToCountry("APAC", "bd")).toBe(true);
    expect(openToCountry("APAC,  EMEA,  LATAM", "de")).toBe(true);
  });
  it("rejects jobs limited to other places", () => {
    expect(openToCountry("USA", "bd")).toBe(false);
    expect(openToCountry("Europe", "bd")).toBe(false);
    expect(openToCountry("Japan, South Korea", "bd")).toBe(false);
  });
});

describe("titleMatches", () => {
  it("keeps titles about the role", () => {
    expect(titleMatches("Senior Software Engineer", q)).toBe(true);
    expect(titleMatches("Software Engineer - App Stores", q)).toBe(true);
    expect(titleMatches("React Engineer", q)).toBe(true);
  });
  it("drops unrelated titles the source's loose search returns", () => {
    expect(titleMatches("Senior Product Manager", q)).toBe(false);
    expect(titleMatches("English to Slovak Review Lead", q)).toBe(false);
  });
});

describe("htmlToText", () => {
  it("keeps paragraphs and list items readable", () => {
    expect(htmlToText("<p>Build APIs &amp; UIs.</p><ul><li>Node.js</li><li>React</li></ul>")).toBe("Build APIs & UIs.\n• Node.js\n• React");
  });
});

describe("free providers", () => {
  const future = Math.floor(Date.now() / 1000) + 30 * 86_400;
  beforeAll(async () => {
    await redis.flushdb();
  });
  afterEach(() => vi.unstubAllGlobals());
  afterAll(() => redis.disconnect());

  it("maps Himalayas jobs, keeps their links, and skips expired and unrelated ones", async () => {
    const jobs = [
      {
        title: "Software Engineer",
        companyName: "Canonical",
        description: "<p>Email cv@canonical.example</p>",
        guid: "https://himalayas.app/companies/canonical/jobs/software-engineer",
        applicationLink: "https://himalayas.app/companies/canonical/jobs/software-engineer?utm_source=api",
        locationRestrictions: [],
        minSalary: 60000,
        maxSalary: 90000,
        currency: "USD",
        salaryPeriod: "annual",
        pubDate: 1796000000,
        expiryDate: future,
      },
      { title: "Software Engineer", companyName: "Old Co", guid: "https://himalayas.app/x/old", expiryDate: 1000 },
      { title: "Account Executive", companyName: "Sales Co", guid: "https://himalayas.app/x/sales", expiryDate: future },
    ];
    const fetchMock = vi.fn(async (url: string) => new Response(JSON.stringify({ jobs: String(url).includes("page=1") ? jobs : [] })));
    vi.stubGlobal("fetch", fetchMock);
    const found = await himalayasProvider.search(q, { keys: { serpapi: null, jsearch: null, adzuna: null } });
    expect(String(fetchMock.mock.calls[0]![0])).toContain("country=BD");
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      source: "himalayas",
      company: "Canonical",
      location: "Remote, worldwide",
      remote: true,
      url: "https://himalayas.app/companies/canonical/jobs/software-engineer",
      applyUrl: "https://himalayas.app/companies/canonical/jobs/software-engineer?utm_source=api",
      applyEmail: "cv@canonical.example",
      salaryMin: 60000,
      salaryPeriod: "year",
      via: "Himalayas",
    });

    // The same search again comes from the cache, not the network.
    await himalayasProvider.search(q, { keys: { serpapi: null, jsearch: null, adzuna: null } });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("keeps only Jobicy jobs open to the user's country", async () => {
    const jobs = [
      { id: 1, url: "https://jobicy.com/jobs/1", jobTitle: "Software Engineer", companyName: "A", jobGeo: "APAC" },
      { id: 2, url: "https://jobicy.com/jobs/2", jobTitle: "Software Engineer", companyName: "B", jobGeo: "USA" },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ jobs }))),
    );
    const found = await jobicyProvider.search(q, { keys: { serpapi: null, jsearch: null, adzuna: null } });
    expect(found.map((j) => j.company)).toEqual(["A"]);
    expect(found[0]).toMatchObject({ source: "jobicy", via: "Jobicy", applyUrl: "https://jobicy.com/jobs/1", location: "Remote, APAC" });
  });
});
