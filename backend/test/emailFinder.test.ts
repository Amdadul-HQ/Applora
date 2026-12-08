import { randomUUID } from "node:crypto";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { redis } from "../src/queues.js";
import {
  baseDomain,
  classifyEmail,
  domainFromJob,
  domainFromResults,
  emailsFromResults,
  emailsInText,
  knownEmails,
  searchEmails,
} from "../src/services/emailFinder.js";

const ownSerp = { keys: { serpapi: { apiKey: "own-key", source: "own" }, jsearch: null, adzuna: null } } as never;
const noKeys = { keys: { serpapi: null, jsearch: null, adzuna: null } } as never;

describe("reading addresses", () => {
  it("finds every address with its context and drops ones for other purposes", () => {
    const found = emailsInText("Send your CV to jane.doe@acme.io or careers@acme.io. Privacy: privacy@acme.io. noreply@acme.io");
    expect(found.map((f) => f.email)).toEqual(["jane.doe@acme.io", "careers@acme.io"]);
    expect(found[0]!.context).toContain("Send your CV");
  });

  it("tells recruiters from shared inboxes", () => {
    expect(classifyEmail("careers@acme.io", "")).toBe("company");
    expect(classifyEmail("hr.team@acme.io", "")).toBe("company");
    expect(classifyEmail("jane.doe@acme.io", "Jane Doe, Talent Acquisition at Acme")).toBe("recruiter");
    expect(classifyEmail("jane.doe@acme.io", "Jane Doe, CFO")).toBe("person");
    // A personal address in the job post itself is whoever runs the hiring.
    expect(classifyEmail("rahim@gmail.com", "Contact", true)).toBe("recruiter");
  });

  it("works out the company's domain", () => {
    expect(baseDomain("careers.acme.co.uk")).toBe("acme.co.uk");
    expect(baseDomain("www.acme.com.bd")).toBe("acme.com.bd");
    expect(baseDomain("jobs.acme.io")).toBe("acme.io");
    expect(domainFromJob({ applyUrl: "https://himalayas.app/x", url: null, description: "Mail hr@acme.io", applyEmail: null })).toBe("acme.io");
    expect(domainFromJob({ applyUrl: "https://careers.acme.io/apply/1", url: null, description: "", applyEmail: null })).toBe("acme.io");
    expect(domainFromJob({ applyUrl: null, url: null, description: "Email me at rahim@gmail.com", applyEmail: null })).toBeNull();
    expect(
      domainFromResults(
        [{ link: "https://www.linkedin.com/company/acme" }, { link: "https://blog.example.org/acme" }, { link: "https://acme-tech.com/about" }],
        "Acme Tech Ltd",
      ),
    ).toBe("acme-tech.com");
  });

  it("puts hiring inboxes before general ones and skips marketing", async () => {
    const { recommend } = await import("../src/services/emailFinder.js");
    const found = emailsFromResults(
      [{ title: "Pakiza", snippet: "mkt@pakiza.io, info@pakiza.io", link: "https://pakiza.io" }, { title: "Jobs", snippet: "career@pakiza.io", link: "https://fb.com/p" }],
      "pakiza.io",
    );
    expect(found.map((f) => f.email)).toEqual(["info@pakiza.io", "career@pakiza.io"]);
    const res = await knownEmails(randomUUID(), { company: "Pakiza", description: "Mail info@pakiza.io or career@pakiza.io", applyEmail: null, applyUrl: null, url: null }, noKeys);
    expect(res.candidates.map((c) => c.email)).toEqual(["career@pakiza.io", "info@pakiza.io"]);
    expect(recommend(res.candidates)).toBe("career@pakiza.io");
  });

  it("keeps only addresses at the company's domain from search results", () => {
    const found = emailsFromResults(
      [
        { title: "Contact Acme", snippet: "Reach our recruiter Jane at jane@acme.io or careers@acme.io. Partner: bob@other.com", link: "https://acme.io/contact" },
        { title: "Acme Bangladesh", snippet: "HR: hr@bd.acme.io", link: "https://bd.acme.io" },
      ],
      "acme.io",
    );
    expect(found.map((f) => [f.email, f.kind])).toEqual([
      ["jane@acme.io", "recruiter"],
      ["careers@acme.io", "company"],
      ["hr@bd.acme.io", "company"],
    ]);
    expect(found[0]!.url).toBe("https://acme.io/contact");
  });
});

describe("finding where to apply", () => {
  afterEach(async () => {
    vi.unstubAllGlobals();
    const keys = await redis.keys("emails:*");
    if (keys.length) await redis.del(...keys);
  });
  afterAll(() => redis.disconnect());

  const job = {
    company: "Acme Tech",
    description: "We're hiring a React Developer. Apply at careers@acme-tech.com",
    applyEmail: "careers@acme-tech.com",
    applyUrl: null,
    url: null,
  };

  it("offers the post's address without searching, and says a search can run", async () => {
    const res = await knownEmails(randomUUID(), job, ownSerp);
    expect(res.candidates.map((c) => [c.email, c.kind, c.source])).toEqual([["careers@acme-tech.com", "company", "post"]]);
    expect(res.recommended).toBe("careers@acme-tech.com");
    expect(res).toMatchObject({ domain: "acme-tech.com", searchedAt: null, canSearch: true });
    expect((await knownEmails(randomUUID(), job, noKeys)).canSearch).toBe(false);
  });

  it("finds the recruiter on Google, picks them over the company inbox, and caches the search", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          organic_results: [{ title: "Acme Tech team", snippet: "Talent Acquisition lead Nadia Islam, nadia.islam@acme-tech.com", link: "https://acme-tech.com/team" }],
        }),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const userId = randomUUID();
    const res = await searchEmails(userId, job, ownSerp, "bd");
    // The domain came from the post, so only the email search ran.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toContain("q=acme-tech.com+email");
    expect(res.candidates.map((c) => [c.email, c.kind, c.source])).toEqual([
      ["nadia.islam@acme-tech.com", "recruiter", "google"],
      ["careers@acme-tech.com", "company", "post"],
    ]);
    expect(res.recommended).toBe("nadia.islam@acme-tech.com");
    expect(res.searchedAt).not.toBeNull();

    // Later views read the cache instead of searching again.
    const again = await knownEmails(userId, job, ownSerp);
    expect(again.recommended).toBe("nadia.islam@acme-tech.com");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("looks up the website first when the post has none, and offers unconfirmed guesses only after an empty search", async () => {
    const replies = [
      { organic_results: [{ link: "https://www.facebook.com/shohoz" }, { link: "https://www.shohoz.com/about" }] },
      { organic_results: [{ title: "Shohoz", snippet: "No addresses here", link: "https://www.shohoz.com" }] },
    ];
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(replies.shift()))));
    const res = await searchEmails(randomUUID(), { ...job, company: "Shohoz", description: "We're hiring.", applyEmail: null }, ownSerp, "bd");
    expect(res.domain).toBe("shohoz.com");
    expect(res.candidates.map((c) => [c.email, c.source])).toEqual([
      ["careers@shohoz.com", "guess"],
      ["hr@shohoz.com", "guess"],
      ["jobs@shohoz.com", "guess"],
    ]);
    // A guess is never chosen for the user.
    expect(res.recommended).toBeNull();
  });
});
