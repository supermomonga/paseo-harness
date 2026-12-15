import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { isInternalAddress, isInternalHostName, isInternalUrl } from "./web-internal.js";
import { callMcpTool, errorText, mcpMessage, nextUtcMidnight, request, retryAtFrom, USER_AGENT, WebProviderError } from "./web-http.js";
import {
  Cooldowns,
  DEFAULT_COOLDOWN_MS,
  DEFAULT_FETCH_ORDER,
  DEFAULT_SEARCH_ORDER,
  describeFailure,
  DSH_PROVIDER_TITLES,
  effectiveOrder,
  fetchRejection,
  searchRejection,
  servedNote,
  skipNote,
  walk,
  WalkAborted,
  WalkFailed,
  type Walkable,
  type WalkOptions,
} from "./web-order.js";
import {
  braveRetryAt,
  bundleWebProviders,
  firecrawlKeylessLimited,
  parseBraveSearch,
  parseExaApiPage,
  parseExaApiSearch,
  parseExaPage,
  parseExaSearch,
  parseFirecrawlPage,
  parseFirecrawlSearch,
  parseJinaPage,
  parseJinaSearch,
  parseKeenablePage,
  parseKeenableSearch,
  parseParallelPage,
  parseParallelSearch,
  parseTavilyPage,
  parseTavilySearch,
  parseTinyFetch,
  parseTinySearch,
  snippetOf,
  VENDORS,
} from "./web-vendors.js";

const FIXTURES = join(import.meta.dir, "..", "test", "fixtures", "web");
const fixture = (name: string) => readFileSync(join(FIXTURES, name), "utf8");
const json = (name: string): unknown => JSON.parse(fixture(name));
/** The text and structured content of a recorded MCP answer. */
const mcp = (name: string) => {
  const result = (mcpMessage(fixture(name))?.result ?? {}) as { content?: Array<{ text: string }>; structuredContent?: unknown; isError?: boolean };
  return { text: result.content?.map((block) => block.text).join("\n\n") ?? "", structured: result.structuredContent, isError: result.isError === true };
};

describe("the order walk (ADR 32)", () => {
  type Answer = { value: string } | Error | "hang";
  const provider = (id: string, answer: Answer | (() => Answer), extra: Partial<Walkable> = {}): Walkable & { calls: number; answer: () => Answer } => {
    const fn = typeof answer === "function" ? answer : () => answer;
    return { id, title: id.toUpperCase(), available: () => true, calls: 0, answer: fn, ...extra };
  };
  const options = (
    providers: ReturnType<typeof provider>[],
    extra: Partial<WalkOptions<ReturnType<typeof provider>, { value: string }>> = {},
  ): WalkOptions<ReturnType<typeof provider>, { value: string }> => ({
    capability: "search",
    order: providers.map((p) => ({ id: p.id, enabled: true })),
    providers: new Map(providers.map((p) => [p.id, p])),
    route: undefined,
    signal: undefined,
    perProviderMs: 1_000,
    totalMs: 5_000,
    cooldowns: new Cooldowns(),
    attempt: async (p, signal) => {
      p.calls++;
      const answer = p.answer();
      if (answer === "hang") return await new Promise<never>(() => {});
      if (answer instanceof Error) throw answer;
      void signal;
      return answer;
    },
    rejects: (result) => (result.value === "" ? "no results" : undefined),
    ...extra,
  });

  test("returns the first that serves, and names the ones passed over", async () => {
    const a = provider("a", new Error("HTTP 500"));
    const b = provider("b", { value: "" });
    const c = provider("c", { value: "found" });
    const d = provider("d", { value: "never" });
    const outcome = await walk(options([a, b, c, d]));
    expect(outcome).toMatchObject({ served: true, result: { value: "found" }, by: "C" });
    expect(outcome.skipped).toEqual([
      { title: "A", reason: "HTTP 500" },
      { title: "B", reason: "no results" },
    ]);
    expect(d.calls).toBe(0);
    expect(servedNote("search", outcome)).toBe("Searched with C. Skipped: A (HTTP 500); B (no results).");
  });

  test("passes over switched-off, unloaded, keyless-unready, and excluded rows without calling them", async () => {
    const off = provider("off", { value: "x" });
    const unready = provider("keyed", { value: "x" }, { ready: async () => false });
    const excluded = provider("remote", { value: "x" });
    const served = provider("direct", { value: "page" });
    const outcome = await walk(
      options([off, unready, excluded, served], {
        order: [
          { id: "off", enabled: false },
          { id: "missing", enabled: true },
          { id: "keyed", enabled: true },
          { id: "remote", enabled: true },
          { id: "direct", enabled: true },
        ],
        exclude: async (id) => (id === "remote" ? "an internal URL" : undefined),
      }),
    );
    expect(outcome.served && outcome.by).toBe("DIRECT");
    expect(outcome.skipped.map((skip) => skip.reason)).toEqual(["not loaded", "no API key", "an internal URL"]);
    expect([off.calls, unready.calls, excluded.calls]).toEqual([0, 0, 0]);
  });

  test("cools a limited web provider down until it says, or for 10 minutes", async () => {
    let now = 1_000_000;
    const cooldowns = new Cooldowns(() => now);
    const said = provider("said", Object.assign(new Error("HTTP 429, rate limited"), { retryAt: now + 60_000 }));
    const silent = provider("silent", new Error("Too Many Requests"));
    const fallback = provider("fallback", { value: "ok" });
    const run = () => walk(options([said, silent, fallback], { cooldowns, now: () => now }));
    await run();
    expect([said.calls, silent.calls]).toEqual([1, 1]);
    const second = await run();
    expect([said.calls, silent.calls]).toEqual([1, 1]);
    expect(second.skipped.map((skip) => skip.reason)).toEqual(["limited until 00:17 UTC", "limited until 00:26 UTC"]);
    now += 61_000;
    await run();
    expect([said.calls, silent.calls]).toEqual([2, 1]);
    now += DEFAULT_COOLDOWN_MS;
    await run();
    expect(silent.calls).toBe(2);
  });

  test("gives up on a web provider that ignores its timeout, and stops at the total limit", async () => {
    const slow = provider("slow", "hang");
    const fast = provider("fast", { value: "ok" });
    const outcome = await walk(options([slow, fast], { perProviderMs: 50 }));
    expect(outcome.served && outcome.by).toBe("FAST");
    expect(outcome.skipped).toEqual([{ title: "SLOW", reason: "timed out after 0 s" }]);
    let clock = 0;
    const late = await walk(
      options([provider("a", new Error("boom")), provider("b", { value: "x" }), provider("c", { value: "y" })], {
        totalMs: 10,
        now: () => (clock += 6),
      }),
    ).catch((error: unknown) => error);
    expect(late).toBeInstanceOf(WalkFailed);
    expect((late as WalkFailed).message).toContain("B and 1 more (not tried: the search time limit ran out)");
  });

  test("stops at once when the caller aborts", async () => {
    const controller = new AbortController();
    const a = provider("a", () => {
      controller.abort();
      return new Error("aborted");
    });
    const b = provider("b", { value: "x" });
    await expect(walk(options([a, b], { signal: controller.signal }))).rejects.toBeInstanceOf(WalkAborted);
    expect(b.calls).toBe(0);
  });

  test("returns the first answer that did not count when none serves, and fails when none answers", async () => {
    const outcome = await walk(options([provider("a", { value: "" }), provider("b", new Error("down"))]));
    expect(outcome).toMatchObject({ served: false, result: { value: "" } });
    expect(servedNote("search", outcome)).toBe("No web provider returned a usable result. Skipped: A (no results); B (down).");
    const failed = await walk(options([provider("a", new Error("down"))])).catch((error: unknown) => error);
    expect((failed as Error).message).toBe("No web provider could search. Skipped: A (down).");
    const none = await walk(options([], { order: [] })).catch((error: unknown) => error);
    expect((none as Error).message).toContain("No web provider is switched on for search");
  });

  test("reads a limit from dsh's own errors, which carry no retry time", () => {
    expect(describeFailure(new Error("DeepSeek returned HTTP 429"), 0).retryAt).toBe(DEFAULT_COOLDOWN_MS);
    expect(describeFailure(new Error("HTTP 401 Unauthorized"), 0).retryAt).toBeUndefined();
    expect(describeFailure(Object.assign(new Error("no credit"), { limited: true }), 0).retryAt).toBe(DEFAULT_COOLDOWN_MS);
    expect(describeFailure(new Error("x".repeat(300)), 0).reason.length).toBe(200);
  });

  test("groups the web providers passed over by reason", () => {
    expect(skipNote([])).toBe("");
    expect(
      skipNote([
        { title: "TinySearch", reason: "no API key" },
        { title: "Exa (keyless)", reason: "HTTP 429" },
        { title: "Tavily", reason: "no API key" },
      ]),
    ).toBe("Skipped: TinySearch, Tavily (no API key); Exa (keyless) (HTTP 429).");
  });
});

describe("the orders", () => {
  test("default to keyless first, with DeepSeek's last and off (ADR 33)", () => {
    expect(DEFAULT_SEARCH_ORDER.slice(0, 4).map((entry) => entry.id)).toEqual(["exa-keyless", "parallel-keyless", "keenable-keyless", "firecrawl-keyless"]);
    expect(DEFAULT_SEARCH_ORDER.filter((entry) => !entry.enabled).map((entry) => entry.id)).toEqual(["deepseek-search-api", "deepseek-official"]);
    expect(DEFAULT_FETCH_ORDER[0]).toEqual({ id: "http", enabled: true });
    expect(DEFAULT_FETCH_ORDER.filter((entry) => !entry.enabled).map((entry) => entry.id)).toEqual(["deepseek-fetch-api"]);
  });

  test("keep the saved rows once each, and append unlisted web providers switched off", () => {
    expect(
      effectiveOrder(
        [
          { id: "b", enabled: true },
          { id: "a", enabled: false },
          { id: "b", enabled: false },
        ],
        ["a", "b", "c"],
        [],
      ),
    ).toEqual([
      { id: "b", enabled: true },
      { id: "a", enabled: false },
      { id: "c", enabled: false },
    ]);
    expect(effectiveOrder(undefined, ["x"], [{ id: "a", enabled: true }])).toEqual([
      { id: "a", enabled: true },
      { id: "x", enabled: false },
    ]);
  });

  test("count a search without sources or text, and a blocked, failed, or empty page, as not served", () => {
    expect(searchRejection({ sources: [] })).toBe("no results");
    expect(searchRejection({ sources: [], content: "An answer." })).toBeUndefined();
    const page = (statusCode: number, kind: string, content: string) => ({ statusCode, body: { kind, content } });
    expect(fetchRejection(page(403, "html", "<p>Blocked</p>"))).toBe("HTTP 403");
    expect(fetchRejection(page(429, "text", "slow down"))).toBe("HTTP 429");
    expect(fetchRejection(page(503, "text", "down"))).toBe("HTTP 503");
    expect(fetchRejection(page(200, "html", "<html><script>app()</script><div id=root></div></html>"))).toBe("empty page");
    expect(fetchRejection(page(404, "html", "<h1>Not found</h1>"))).toBeUndefined();
    expect(fetchRejection(page(200, "text", "Hello"))).toBeUndefined();
  });
});

describe("internal URLs (ADR 34)", () => {
  test("are recognised by name and by address", () => {
    for (const host of ["localhost", "app.localhost", "printer.local", "db.internal", "127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "::", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:7f00:1"])
      expect([host, isInternalHostName(host)]).toEqual([host, true]);
    for (const host of ["example.com", "8.8.8.8", "172.32.0.1", "100.128.0.1", "192.169.0.1", "2606:4700::1111", "localhost.example.com"]) expect([host, isInternalHostName(host)]).toEqual([host, false]);
    expect(isInternalAddress("not an address")).toBe(false);
  });

  test("include hosts whose DNS answer is internal, but not hosts that do not resolve", async () => {
    const resolver = (answers: Record<string, string[]>) => async (host: string) => answers[host] ?? [];
    const dns = resolver({ "wiki.corp.example": ["10.0.0.5"], "example.com": ["93.184.215.14"], "mixed.example": ["93.184.215.14", "192.168.0.2"] });
    expect(await isInternalUrl("https://wiki.corp.example/page", dns)).toBe(true);
    expect(await isInternalUrl("https://mixed.example/", dns)).toBe(true);
    expect(await isInternalUrl("https://example.com/", dns)).toBe(false);
    expect(await isInternalUrl("https://unresolved.example/", dns)).toBe(false);
    // The URL parser normalises numeric hosts, so these are caught without DNS.
    expect(await isInternalUrl("http://2130706433/", dns)).toBe(true);
    expect(await isInternalUrl("http://[::1]:3000/", dns)).toBe(true);
    expect(await isInternalUrl("not a url", dns)).toBe(false);
  });
});

describe("the web providers' HTTP", () => {
  let server: Server;
  let base: string;
  const seen: Array<{ url: string; headers: Record<string, string | string[] | undefined>; body: string }> = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        seen.push({ url: req.url ?? "", headers: req.headers, body });
        if (req.url === "/limited") {
          res.writeHead(429, { "content-type": "application/json", "retry-after": "30" });
          res.end(JSON.stringify({ error: { message: "Slow down" } }));
        } else if (req.url === "/exhausted") {
          res.writeHead(429, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { code: "RATE_LIMIT_EXCEEDED", message: "Daily allowance used up", details: { reason: "free_allowance_exhausted" } } }));
        } else if (req.url === "/site-limit") {
          res.writeHead(429, { "content-type": "application/json", "retry-after": "30" });
          res.end(JSON.stringify({ error: "Too many requests", code: "public_domain_requires_api_key", message: "This site needs an API key" }));
        } else if (req.url === "/refused") {
          res.writeHead(401, { "content-type": "application/json" });
          res.end(JSON.stringify({ message: "Invalid API key" }));
        } else if (req.url === "/mcp") {
          res.writeHead(200, { "content-type": "text/event-stream" });
          res.end(fixture("exa-fetch-error.sse"));
        } else {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });

  afterAll(() => server.close());

  const signal = () => AbortSignal.timeout(5_000);

  test("names the Bundle, never another product (ADR 33)", async () => {
    expect(USER_AGENT).toMatch(/^paseo-harness\/\d/u);
    const answer = await request(`${base}/ok`, { vendor: "Test", json: { q: 1 }, signal: signal() });
    expect(answer.body).toEqual({ ok: true });
    expect(seen.at(-1)?.headers["user-agent"]).toBe(USER_AGENT);
    expect(seen.at(-1)?.body).toBe('{"q":1}');
  });

  test("reports limits with when they lift, and refusals without", async () => {
    const now = Date.UTC(2026, 11, 15, 20, 0, 0);
    const limited = (await request(`${base}/limited`, { vendor: "Test", signal: signal(), now: () => now }).catch((error: unknown) => error)) as WebProviderError;
    expect(limited).toBeInstanceOf(WebProviderError);
    expect([limited.limited, limited.retryAt, limited.status]).toEqual([true, now + 30_000, 429]);
    expect(limited.message).toBe("Test: HTTP 429, rate limited: Slow down");
    const tinyfish = (status: number, body: unknown, at: number) =>
      status === 429 && (body as { error?: { details?: { reason?: string } } }).error?.details?.reason === "free_allowance_exhausted" ? nextUtcMidnight(at) : undefined;
    const exhausted = (await request(`${base}/exhausted`, { vendor: "TinySearch", signal: signal(), now: () => now, retryAt: tinyfish }).catch((error: unknown) => error)) as WebProviderError;
    expect(exhausted.retryAt).toBe(Date.UTC(2026, 11, 16));
    const refused = (await request(`${base}/refused`, { vendor: "Test", signal: signal() }).catch((error: unknown) => error)) as WebProviderError;
    expect([refused.limited, refused.retryAt]).toEqual([false, undefined]);
    expect(refused.message).toBe("Test: HTTP 401, the API key or the request was refused: Invalid API key");
    // A vendor's limit on one site does not pass the whole Web provider over.
    const limitedSite = (_status: number, body: unknown) => ((body as { code?: string }).code === "public_domain_requires_api_key" ? false : undefined);
    const site = (await request(`${base}/site-limit`, { vendor: "Keenable", signal: signal(), limited: limitedSite }).catch((error: unknown) => error)) as WebProviderError;
    expect([site.limited, site.retryAt, site.status]).toEqual([false, undefined, 429]);
    expect(describeFailure(site, now).retryAt).toBeUndefined();
  });

  test("reads the vendors' error bodies", () => {
    expect(errorText({ type: "ErrorResponse", error: { id: "x", status: 422, code: "SUBSCRIPTION_TOKEN_INVALID", detail: "The provided subscription token is invalid." } }, "")).toBe(
      "The provided subscription token is invalid.",
    );
    expect(errorText({ detail: { error: "Unauthorized: missing or invalid API key." } }, "")).toBe("Unauthorized: missing or invalid API key.");
    expect(errorText({ success: false, error: "Payment Required: Insufficient credits" }, "")).toBe("Payment Required: Insufficient credits");
  });

  test("reads when a limit lifts from the usual headers", () => {
    const now = 1_700_000_000_000;
    expect(retryAtFrom(new Headers({ "retry-after": "12" }), now)).toBe(now + 12_000);
    expect(retryAtFrom(new Headers({ "retry-after": "Wed, 15 Dec 2026 20:00:00 GMT" }), now)).toBe(Date.UTC(2026, 11, 15, 20));
    expect(retryAtFrom(new Headers({ "x-ratelimit-reset": "2026-12-15T19:08:26.166Z" }), now)).toBe(Date.parse("2026-12-15T19:08:26.166Z"));
    expect(retryAtFrom(new Headers({ "x-ratelimit-reset": "1700000060" }), now)).toBe(1_700_000_060_000);
    expect(retryAtFrom(new Headers({ "x-ratelimit-reset": "45" }), now)).toBe(now + 45_000);
    expect(retryAtFrom(new Headers({ "x-ratelimit-reset": "1, 1419704" }), now)).toBe(now + 1_000);
    expect(retryAtFrom(new Headers({}), now)).toBeUndefined();
  });

  test("reads the vendors' own limit signals", () => {
    const now = 1_700_000_000_000;
    const headers = new Headers({ "x-ratelimit-reset": "1, 1419704" });
    expect(braveRetryAt(429, { error: { code: "RATE_LIMITED" } }, now, headers)).toBe(now + 1_000);
    expect(braveRetryAt(429, { error: { code: "QUOTA_LIMITED" } }, now, headers)).toBe(now + 1_419_704_000);
    expect(firecrawlKeylessLimited(429, { success: false, error: "You've hit Firecrawl's keyless free tier rate limit.", signup_url: "https://firecrawl.dev/k/x" })).toBe(true);
    expect(firecrawlKeylessLimited(403, { success: false, error: "Unsupported site", code: "UNSUPPORTED_SITE" })).toBeUndefined();
  });

  test("calls a hosted MCP tool in one request and reads SSE answers", async () => {
    const answer = await callMcpTool(`${base}/mcp`, "web_fetch_exa", { urls: ["https://nonexistent.invalid/"] }, { vendor: "Exa", signal: signal() });
    expect(answer).toMatchObject({ isError: true, text: "Error fetching URL(s): https://nonexistent.invalid/: CRAWL_NETWORK_ERROR" });
    const sent = JSON.parse(seen.at(-1)?.body ?? "{}");
    expect(sent).toMatchObject({ jsonrpc: "2.0", method: "tools/call", params: { name: "web_fetch_exa" } });
    expect(seen.at(-1)?.headers.accept).toBe("application/json, text/event-stream");
    expect(mcpMessage('{"jsonrpc":"2.0","id":1,"result":{"content":[]}}')).toEqual({ jsonrpc: "2.0", id: 1, result: { content: [] } });
  });
});

describe("the Bundle's web providers read their vendors' answers (ADR 33)", () => {
  test("Exa (keyless)", () => {
    const sources = parseExaSearch(mcp("exa-search.sse").text);
    expect(sources).toHaveLength(2);
    expect(sources[0]).toMatchObject({ url: "https://www.typescriptlang.org/docs/handbook/release-notes/typescript-5-0.html", title: "TypeScript: Documentation - TypeScript 5.0", publishedAt: "2026-12-14T00:00:00.000Z" });
    expect(sources[0]?.snippet).toStartWith("TypeScript now targets ECMAScript 2018.");
    expect(sources[1]?.publishedAt).toBeUndefined();
    const page = parseExaPage(mcp("exa-fetch.sse").text, "https://en.wikipedia.org/wiki/Markdown");
    expect(page).toMatchObject({ url: "https://en.wikipedia.org/wiki/Markdown", statusCode: 200, truncated: true, body: { kind: "text" } });
    expect(page.body.content).toStartWith("# Markdown\n");
    expect(page.body.content).not.toContain("Call web_fetch_exa");
    expect(mcp("exa-fetch-error.sse").isError).toBe(true);
  });

  test("Parallel (keyless)", () => {
    const search = mcp("parallel-search.sse");
    const sources = parseParallelSearch(search.structured);
    expect(sources).toHaveLength(2);
    expect(sources[0]).toMatchObject({ url: "https://devblogs.microsoft.com/typescript/announcing-typescript-5-0", publishedAt: "2023-03-16" });
    expect(parseParallelSearch(JSON.parse(search.text))).toEqual(sources);
    const page = parseParallelPage(mcp("parallel-fetch.sse").structured, "https://example.com");
    expect(page.body.content).toStartWith("# Example Domain\n\n");
    expect(() => parseParallelPage(mcp("parallel-fetch-error.sse").structured, "https://nonexistent.invalid/")).toThrow("Parallel could not fetch the page (connect_error)");
  });

  test("Firecrawl", () => {
    const sources = parseFirecrawlSearch(json("firecrawl-search.json"));
    expect(sources).toHaveLength(2);
    expect(sources.every((item) => item.url.startsWith("https://") && item.title && item.snippet)).toBe(true);
    const page = parseFirecrawlPage(json("firecrawl-scrape.json"), "https://example.com");
    expect(page).toMatchObject({ statusCode: 200, body: { kind: "text" } });
    expect(page.body.content).toContain("Example Domain");
  });

  test("Keenable (keyless)", () => {
    const sources = parseKeenableSearch(json("keenable-search.json"));
    expect(sources).toHaveLength(2);
    expect(sources[0]?.snippet).toBeString();
    const page = parseKeenablePage(json("keenable-fetch.json"), "https://example.com");
    expect(page.body.content).toStartWith("# Example Domain\n\n");
    const blocked = { results: [{ url: "https://x.example", error: { error: "Not found", code: "page_not_found", type: "target_error", retryable: false, status: 404 } }] };
    expect(() => parseKeenablePage(blocked, "https://x.example")).toThrow("Keenable could not fetch the page (page_not_found, HTTP 404)");
  });

  test("Jina Reader and Jina's search", () => {
    const page = parseJinaPage(json("jina-fetch.json"), "https://example.com");
    expect(page).toMatchObject({ statusCode: 200, body: { kind: "text" } });
    expect(page.body.content).toContain("Example Domain");
    expect(parseJinaPage({ code: 200, data: { title: "T", url: "https://a.example/?q=1", finalUrl: "https://a.example/final", content: "Text" } }, "https://a.example/?q=1").url).toBe("https://a.example/final");
    const sources = parseJinaSearch({
      code: 200,
      status: 20000,
      data: [
        { title: "Example", url: "https://example.com/", description: "A <b>snippet</b>", date: "Jan 2, 2026", content: "" },
        { title: "No URL", description: "x" },
      ],
    });
    expect(sources).toEqual([{ url: "https://example.com/", title: "Example", snippet: "A <b>snippet</b>", publishedAt: "Jan 2, 2026" }]);
  });

  test("Exa and Parallel with a key, from their documented answers", () => {
    const exa = parseExaApiSearch({
      requestId: "r",
      results: [{ id: "u", url: "https://arxiv.org/html/2608.21702", title: "Paper", publishedDate: "2026-08-20T00:00:00.000Z", author: null, highlights: ["First passage", "Second"] }],
    });
    expect(exa).toEqual([{ url: "https://arxiv.org/html/2608.21702", title: "Paper", snippet: "First passage … Second", publishedAt: "2026-08-20T00:00:00.000Z" }]);
    const page = parseExaApiPage({ results: [{ url: "https://example.com/", title: "Example Domain", text: "Body" }], statuses: [{ id: "https://example.com/", status: "success", source: "cached" }] }, "https://example.com");
    expect(page.body.content).toBe("# Example Domain\n\nBody");
    const failed = { results: [], statuses: [{ id: "https://example.com/x", status: "error", error: { tag: "CRAWL_HTTP_404", httpStatusCode: 404 } }] };
    expect(() => parseExaApiPage(failed, "https://example.com/x")).toThrow("Exa could not fetch the page (CRAWL_HTTP_404)");
    const parallel = parseParallelSearch({
      search_id: "s",
      results: [{ url: "https://www.example.com", title: "Sample webpage title", publish_date: "2024-01-15", excerpts: ["Sample excerpt 1", "Sample excerpt 2"] }],
      warnings: [],
    });
    expect(parallel).toEqual([{ url: "https://www.example.com", title: "Sample webpage title", snippet: "Sample excerpt 1 … Sample excerpt 2", publishedAt: "2024-01-15" }]);
    const extract = { results: [], errors: [{ url: "https://example.com/x", error_type: "fetch_error", http_status_code: 404, content: null }] };
    expect(() => parseParallelPage(extract, "https://example.com/x")).toThrow("Parallel could not fetch the page (fetch_error, HTTP 404)");
  });

  test("Tavily and Brave Search, from their documented answers", () => {
    const tavily = parseTavilySearch({
      query: "q",
      results: [{ title: "Title", url: "https://example.com/a", content: "Snippet text", score: 0.81, raw_content: null, published_date: "Tue, 11 Mar 2025 17:00:00 GMT" }],
      response_time: 1.67,
    });
    expect(tavily).toEqual([{ url: "https://example.com/a", title: "Title", snippet: "Snippet text", publishedAt: "Tue, 11 Mar 2025 17:00:00 GMT" }]);
    const page = parseTavilyPage({ results: [{ url: "https://example.com/a", raw_content: "# Heading\n\nBody" }], failed_results: [] }, "https://example.com/a");
    expect(page.body.content).toBe("# Heading\n\nBody");
    expect(() => parseTavilyPage({ results: [], failed_results: [{ url: "https://example.com/a", error: "Failed to fetch url" }] }, "https://example.com/a")).toThrow(
      "Tavily could not fetch the page (Failed to fetch url)",
    );
    const brave = parseBraveSearch({
      type: "search",
      web: { type: "search", results: [{ title: "Title", url: "https://example.com/b", description: "Description", page_age: "2025-01-15T00:00:00", age: "3 months ago" }] },
    });
    expect(brave).toEqual([{ url: "https://example.com/b", title: "Title", snippet: "Description", publishedAt: "2025-01-15T00:00:00" }]);
    expect(parseBraveSearch({ type: "search", query: { original: "q" } })).toEqual([]);
  });

  test("every Bundle row of the default orders is a web provider the Bundle registers", () => {
    const providers = bundleWebProviders();
    const ids = (capability: "search" | "fetch") => new Set(providers.filter((provider) => provider[capability]).map((provider) => provider.id));
    for (const [capability, order] of [["search", DEFAULT_SEARCH_ORDER], ["fetch", DEFAULT_FETCH_ORDER]] as const) {
      const bundle = order.map((entry) => entry.id).filter((id) => DSH_PROVIDER_TITLES[id] === undefined);
      expect(new Set(bundle)).toEqual(ids(capability));
    }
    expect(new Set(providers.map((provider) => provider.vendor.id))).toEqual(new Set(Object.keys(VENDORS)));
    expect(providers.every((provider) => provider.needsKey === !provider.id.endsWith("-keyless"))).toBe(true);
  });

  test("TinyFish, from its documented answers", () => {
    const sources = parseTinySearch({
      query: "q",
      results: [
        { position: 1, site_name: "example.com", title: "Example", snippet: "An  example\nsnippet", url: "https://example.com/", date: "2026-01-02" },
        { position: 2, site_name: "no-url", title: "Skipped" },
      ],
      total_results: 2,
      page: 0,
    });
    expect(sources).toEqual([{ url: "https://example.com/", title: "Example", snippet: "An example snippet", publishedAt: "2026-01-02" }]);
    const page = parseTinyFetch({ results: [{ url: "https://example.com", final_url: "https://example.com/", title: "Example Domain", text: "Body text", format: "markdown" }], errors: [] }, "https://example.com");
    expect(page).toMatchObject({ url: "https://example.com/", body: { kind: "text", content: "# Example Domain\n\nBody text" } });
    expect(() => parseTinyFetch({ results: [], errors: [{ url: "https://example.com", error: "bot_blocked" }] }, "https://example.com")).toThrow("TinyFetch could not fetch the page (bot_blocked)");
  });

  test("snippets are one bounded line", () => {
    expect(snippetOf("  a\n\n b  ")).toBe("a b");
    expect(snippetOf("x".repeat(2_000))?.length).toBe(1_000);
    expect(snippetOf("   ")).toBeUndefined();
  });
});
