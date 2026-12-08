import { afterEach, describe, expect, it, vi } from "vitest";

// With a Serper key the Google Search source runs on it instead of SerpApi, as Applora's own key.
vi.mock("../src/config.js", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../src/config.js")>();
  return { ...mod, config: { ...mod.config, SERPER_API_KEY: "serper-test-key" } };
});

const { googleWebProvider } = await import("../src/services/search/googleWeb.js");

const q = { title: "React Developer", keywords: [], location: "Dhaka", country: "BD", remoteOnly: false };
const noKeys = { keys: { serpapi: null, jsearch: null, adzuna: null } } as never;

describe("googleWebProvider on Serper", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("runs without a SerpApi key and isn't tied to the user's keys", () => {
    expect(googleWebProvider.enabled(noKeys)).toBe(true);
    expect(googleWebProvider.keyProvider).toBeUndefined();
  });

  it("posts the query to Serper and counts the same post behind two redirect links once", async () => {
    const organic = [
      {
        title: "Pakiza Software Ltd. hiring Frontend Engineer with Next.js ...",
        link: "https://www.facebook.com/groups/it.jobs/posts/278/",
        snippet: "hiring Frontend Engineer with Next.js and React experience in Dhaka ... vacancy #job #reactjs",
      },
      {
        title: "📢 WE ARE HIRING! | SYNESIS IT",
        link: "https://www.google.com/goto?url=ABC&gsessionid=first",
        snippet: "Synesis IT is looking for a skilled Front-End Developer to build our web apps with React developer tools.",
      },
      // The same post again with a new session id.
      {
        title: "📢 WE ARE HIRING! | SYNESIS IT",
        link: "https://www.google.com/goto?url=XYZ&gsessionid=second",
        snippet: "Synesis IT is looking for a skilled Front-End Developer to build our web apps with React developer tools.",
      },
    ];
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ organic })));
    vi.stubGlobal("fetch", fetchMock);

    const found = await googleWebProvider.search(q, noKeys);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://google.serper.dev/search");
    expect((init!.headers as Record<string, string>)["X-API-KEY"]).toBe("serper-test-key");
    expect(JSON.parse(String(init!.body))).toMatchObject({ gl: "bd", tbs: "qdr:m" });

    expect(found.map((j) => [j.title, j.company, j.location])).toEqual([
      ["Frontend Engineer", "Pakiza Software Ltd.", "Dhaka"],
      ["Front-End Developer", "SYNESIS IT", null],
    ]);
    // Google's redirect links change between searches, so they're keyed by the post's text.
    expect(found[1]!.externalId).toMatch(/^google:[0-9a-f]{32}$/);
  });

  it("reports Serper's error message", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ message: "Not enough credits" }))));
    await expect(googleWebProvider.search(q, noKeys)).rejects.toThrow("Serper: Not enough credits");
  });
});
