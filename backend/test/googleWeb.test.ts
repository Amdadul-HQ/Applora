import { afterEach, describe, expect, it, vi } from "vitest";
import { googleQueries, googleWebProvider } from "../src/services/search/googleWeb.js";

const q = { title: "React Developer", keywords: [], location: "Dhaka, Bangladesh", country: "bd", remoteOnly: false };
const ctx = { keys: { serpapi: { apiKey: "test-key", source: "platform" }, jsearch: null, adzuna: null } } as never;

describe("googleQueries", () => {
  it("searches social hiring posts and the rest of the web, like a person would", () => {
    const [social, web] = googleQueries(q);
    expect(social).toContain('"React Developer"');
    expect(social).toContain('"hiring"');
    expect(social).toContain("Dhaka, Bangladesh");
    expect(social).toContain("site:linkedin.com/posts");
    expect(web).toContain("-site:indeed.com");
  });
  it("searches remote instead of the city for remote-only roles", () => {
    const [social] = googleQueries({ ...q, remoteOnly: true });
    expect(social).toContain("remote");
    expect(social).not.toContain("Dhaka");
  });
});

describe("googleWebProvider", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("turns Google results into jobs and skips listing pages, non-hiring posts and repeats", async () => {
    const post = {
      title: "Shohoz Tech on LinkedIn: We're hiring a React Developer in Dhaka | 12 comments",
      link: "https://www.linkedin.com/posts/shohoz_hiring-react-activity-1",
      snippet: "We're hiring a React Developer. Send your CV to jobs@shohoz.example. Salary 80k BDT per month.",
      date: "3 days ago",
      source: "LinkedIn · Shohoz Tech",
    };
    const results = [
      [
        post,
        { title: "52 React Developer jobs in Dhaka", link: "https://bdjobs.example/list", snippet: "Apply now to 52 jobs." },
        { title: "Why React is great", link: "https://blog.example/react", snippet: "A blog post about hooks." },
      ],
      [post],
    ];
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ organic_results: results.shift() })));
    vi.stubGlobal("fetch", fetchMock);

    const found = await googleWebProvider.search(q, ctx);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const url = new URL(String((fetchMock.mock.calls[0] as unknown[])[0]));
    expect(url.searchParams.get("engine")).toBe("google");
    expect(url.searchParams.get("gl")).toBe("bd");
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      source: "google_web",
      company: "Shohoz Tech",
      location: "Dhaka, Bangladesh",
      url: post.link,
      applyEmail: "jobs@shohoz.example",
      via: "LinkedIn · Shohoz Tech",
    });
    expect(found[0]!.title).toMatch(/React Developer/);
    expect(found[0]!.postedAt).toBeInstanceOf(Date);
  });

  it("returns nothing when Google has no results", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "Google hasn't returned any results for this query." }))));
    expect(await googleWebProvider.search(q, ctx)).toEqual([]);
  });
});

describe("toFoundJob", () => {
  it("skips a Facebook group's front page, which isn't one posting", async () => {
    const { toFoundJob } = await import("../src/services/search/googleWeb.js");
    const r = { title: "We're hiring React Developers", link: "https://www.facebook.com/groups/jobs.bd/", snippet: "We're hiring a React Developer." };
    expect(toFoundJob(r, q)).toBeNull();
    expect(toFoundJob({ ...r, link: "https://www.facebook.com/groups/jobs.bd/posts/123/" }, q)).not.toBeNull();
  });
});

describe("search quality", () => {
  const base = { title: "Software Engineer", keywords: [], location: null, country: "bd", remoteOnly: false };

  it("names the country when the role has no city, so results stay local", () => {
    for (const query of googleQueries(base)) expect(query).toContain('"Bangladesh"');
  });

  it("skips job boards' role pages, title-only listings and people asking for jobs", async () => {
    const { toFoundJob } = await import("../src/services/search/googleWeb.js");
    const hiring = "We're hiring a Software Engineer. Apply now.";
    expect(toFoundJob({ title: "Software Engineer jobs", link: "https://www.ycombinator.com/jobs/role/software-engineer", snippet: hiring }, base)).toBeNull();
    expect(toFoundJob({ title: "Software Engineer Jobs | Wellfound", link: "https://wellfound.com/role/software-engineer", snippet: hiring }, base)).toBeNull();
    expect(
      toFoundJob({ title: "Is there any part time job vacancy for senior software engineer", link: "https://www.facebook.com/groups/a/posts/1/", snippet: "hiring?" }, base),
    ).toBeNull();
  });

  it("drops posts for other roles that only mention the searched one", async () => {
    const { toFoundJob } = await import("../src/services/search/googleWeb.js");
    const r = { title: "Acme hiring Technical Recruiter", link: "https://www.facebook.com/groups/a/posts/2/", snippet: "We're hiring a Technical Recruiter to hire great people." };
    expect(toFoundJob(r, base)).toBeNull();
  });

  it("cleans up who posted: stray dashes, site names, LinkedIn link slugs", async () => {
    const { toFoundJob, linkedInPoster } = await import("../src/services/search/googleWeb.js");
    expect(linkedInPoster("https://www.linkedin.com/posts/mohit-phogat-41171112b_hiring-software-engineer-activity-1")).toBe("Mohit Phogat");
    const job = toFoundJob(
      { title: "Senior Software Engineer Job Opening", link: "https://www.linkedin.com/posts/natasha-bowman_senior-software-engineer-activity-7", snippet: "We're hiring a Senior Software Engineer.", source: "LinkedIn" },
      base,
    );
    expect(job?.company).toBe("Natasha Bowman");
    const dashed = toFoundJob(
      { title: "Mohit Phogat - hiring Software Engineer", link: "https://www.linkedin.com/posts/x_y-activity-1", snippet: "We're hiring a Software Engineer." },
      base,
    );
    expect(dashed?.company).toBe("Mohit Phogat");
  });
});

describe("more cleanup", () => {
  const base = { title: "Software Engineer", keywords: [], location: null, country: "bd", remoteOnly: false };
  it("doesn't take the country for the company, and skips 'jobs from …' listings", async () => {
    const { toFoundJob } = await import("../src/services/search/googleWeb.js");
    const job = toFoundJob(
      { title: "Junior Software Engineer job opening", link: "https://www.facebook.com/groups/a/posts/9/", snippet: "We're hiring a Junior Software Engineer at Bangladesh." },
      base,
    );
    expect(job?.company).not.toBe("Bangladesh");
    expect(
      toFoundJob({ title: "Remote software engineer jobs from Indonesia (2026)", link: "https://example.com/remote", snippet: "Hiring now, apply now." }, base),
    ).toBeNull();
  });
});
