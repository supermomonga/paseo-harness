import type { WebFetchResult, WebSearchResult, WebSearchSource } from "@deepseek-ai/dsh-web";
import { callMcpTool, capPage, list, MAX_PAGE_CHARS, nextUtcMidnight, record, request, text, WebProviderError } from "./web-http.js";

/**
 * The Bundle's Web providers (ADR 33): keyless ones that their vendors offer for free use, and
 * keyed ones. A vendor that works both ways has a keyless and a keyed Web provider. Parsers are
 * exported for the unit tests, which run them on recorded answers.
 */

/** One vendor: its display name and the credential its keyed Web providers read. */
export interface Vendor {
  readonly id: string;
  readonly name: string;
  /** The dsh credential that holds the vendor's API key (ADR 33). */
  readonly keyRef: string;
  /** Where to get a key. */
  readonly keyUrl: string;
}

export const VENDORS: Readonly<Record<string, Vendor>> = {
  exa: { id: "exa", name: "Exa", keyRef: "EXA_API_KEY", keyUrl: "https://dashboard.exa.ai/api-keys" },
  parallel: { id: "parallel", name: "Parallel", keyRef: "PARALLEL_API_KEY", keyUrl: "https://platform.parallel.ai" },
  firecrawl: { id: "firecrawl", name: "Firecrawl", keyRef: "FIRECRAWL_API_KEY", keyUrl: "https://www.firecrawl.dev/app/api-keys" },
  keenable: { id: "keenable", name: "Keenable", keyRef: "KEENABLE_API_KEY", keyUrl: "https://keenable.ai" },
  jina: { id: "jina", name: "Jina", keyRef: "JINA_API_KEY", keyUrl: "https://jina.ai/api-dashboard" },
  tinyfish: { id: "tinyfish", name: "TinyFish", keyRef: "TINYFISH_API_KEY", keyUrl: "https://agent.tinyfish.ai/api-keys" },
  tavily: { id: "tavily", name: "Tavily", keyRef: "TAVILY_API_KEY", keyUrl: "https://app.tavily.com" },
  brave: { id: "brave", name: "Brave Search", keyRef: "BRAVE_API_KEY", keyUrl: "https://api-dashboard.search.brave.com" },
};

export interface VendorCall {
  /** The vendor's API key; set for keyed Web providers only. */
  readonly key: string | undefined;
  readonly signal: AbortSignal;
}

interface SearchSide {
  readonly title: string;
  readonly description: string;
  run(query: string, maxResults: number, call: VendorCall): Promise<WebSearchResult>;
}

interface FetchSide {
  readonly title: string;
  readonly description: string;
  run(url: string, call: VendorCall): Promise<WebFetchResult>;
}

/** One of the Bundle's Web providers, with its search side, its fetch side, or both. */
export interface BundleWebProvider {
  readonly id: string;
  readonly vendor: Vendor;
  readonly needsKey: boolean;
  readonly search?: SearchSide;
  readonly fetch?: FetchSide;
}

const MAX_SNIPPET_CHARS = 1_000;

const flat = (value: string) => value.replace(/\s+/gu, " ").trim();

/** A snippet as dsh's tool reads it: one line, bounded. */
export function snippetOf(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const line = flat(value);
  if (line === "") return undefined;
  return line.length > MAX_SNIPPET_CHARS ? `${line.slice(0, MAX_SNIPPET_CHARS - 1)}…` : line;
}

/** A search source with only the fields that are set. */
function source(url: string | undefined, title: string | undefined, snippet: string | undefined, publishedAt: string | undefined): WebSearchSource[] {
  if (url === undefined) return [];
  const cut = snippetOf(snippet);
  const date = publishedAt !== undefined && publishedAt !== "N/A" && !Number.isNaN(Date.parse(publishedAt)) ? publishedAt : undefined;
  return [{ url, ...(title ? { title: flat(title) } : {}), ...(cut ? { snippet: cut } : {}), ...(date ? { publishedAt: date } : {}) }];
}

const searchResult = (sources: WebSearchSource[], maxResults: number): WebSearchResult => ({
  sources: sources.slice(0, maxResults),
  truncated: sources.length > maxResults,
});

/** Page text as a fetch result, with the title on top unless the text starts with it. */
export function pageResult(url: string, title: string | undefined, content: string, statusCode = 200): WebFetchResult {
  const head = content.trimStart().slice(0, 300);
  const titled = title && !head.includes(flat(title)) ? `# ${flat(title)}\n\n${content}` : content;
  const capped = capPage(titled);
  return { url, statusCode, body: { kind: "text", content: capped.content }, truncated: capped.truncated };
}

const bearer = (key: string | undefined): Record<string, string> => (key ? { Authorization: `Bearer ${key}` } : {});

// ── Exa ────────────────────────────────────────────────────────────────────────────────────

const EXA_MCP = "https://mcp.exa.ai/mcp";

/** Exa's keyless search answer: entries of `Title:`, `URL:`, `Published:`, `Author:`, `Highlights:` lines, split by `---`. */
export function parseExaSearch(answer: string): WebSearchSource[] {
  return answer.split(/\n-{3,}\n/u).flatMap((entry) => {
    const field = (name: string) => new RegExp(`^${name}:[ \\t]*(.*)$`, "mu").exec(entry)?.[1]?.trim();
    const highlights = /^Highlights:[ \t]*\n?([\s\S]*)$/mu.exec(entry)?.[1];
    const snippet = highlights
      ?.split("\n")
      .filter((line) => line.trim() !== "..." && !/^#+\s/u.test(line.trim()))
      .join(" ");
    return source(field("URL"), field("Title"), snippet, field("Published"));
  });
}

const EXA_MORE = /\n*\[Showing characters \d+ to \d+\. Call web_fetch_exa[^\]]*\]\s*$/u;

/** Exa's keyless page: `# title`, `URL:`, `Published:` lines, the text, and a note when it was cut. */
export function parseExaPage(answer: string, url: string): WebFetchResult {
  const truncated = EXA_MORE.test(answer);
  const body = answer.replace(EXA_MORE, "");
  const result = pageResult(/^URL:\s*(\S+)/mu.exec(body)?.[1] ?? url, undefined, body);
  return truncated ? { ...result, truncated: true } : result;
}

const exaKeyless: BundleWebProvider = {
  id: "exa-keyless",
  vendor: VENDORS.exa!,
  needsKey: false,
  search: {
    title: "Exa (keyless)",
    description: "Free without a key, at a rate limit Exa does not publish. Works only over a direct IPv4 connection, not through a proxy.",
    async run(query, maxResults, call) {
      const answer = await callMcpTool(EXA_MCP, "web_search_exa", { query, objective: query, numResults: maxResults }, { vendor: "Exa", signal: call.signal });
      if (answer.isError) throw new WebProviderError(`Exa: ${answer.text}`);
      return searchResult(parseExaSearch(answer.text), maxResults);
    },
  },
  fetch: {
    title: "Exa (keyless)",
    description: "Free without a key, at a rate limit Exa does not publish. Returns at most about 40,000 characters of a page.",
    async run(url, call) {
      const answer = await callMcpTool(EXA_MCP, "web_fetch_exa", { urls: [url], maxCharacters: 40_000 }, { vendor: "Exa", signal: call.signal });
      if (answer.isError) throw new WebProviderError(`Exa: ${answer.text}`);
      return parseExaPage(answer.text, url);
    },
  },
};

const EXA_API = "https://api.exa.ai";

/** Exa's search API: `results[]` with highlights, the query-relevant passages, as the snippet. */
export function parseExaApiSearch(body: unknown): WebSearchSource[] {
  return list(record(body).results).flatMap((item) => {
    const entry = record(item);
    const highlights = list(entry.highlights).filter((highlight): highlight is string => typeof highlight === "string");
    return source(text(entry.url), text(entry.title), highlights.join(" … ") || text(entry.text), text(entry.publishedDate));
  });
}

/** Exa's contents API: the page in `results[]`, or why not in `statuses[]`. */
export function parseExaApiPage(body: unknown, url: string): WebFetchResult {
  const answer = record(body);
  const page = record(list(answer.results)[0]);
  const content = text(page.text);
  if (content === undefined) {
    const status = record(list(answer.statuses)[0]);
    const tag = text(record(status.error).tag);
    throw new WebProviderError(`Exa could not fetch the page${tag ? ` (${tag})` : ""}`);
  }
  return pageResult(text(page.url) ?? url, text(page.title), content);
}

const exaApi: BundleWebProvider = {
  id: "exa-api",
  vendor: VENDORS.exa!,
  needsKey: true,
  search: {
    title: "Exa (API key)",
    description: "Uses EXA_API_KEY. About $7 per 1,000 searches; Exa gives $10 of credit a month.",
    async run(query, maxResults, { key, signal }) {
      const answer = await request(`${EXA_API}/search`, {
        vendor: "Exa",
        headers: { "x-api-key": key ?? "" },
        json: { query, type: "auto", numResults: maxResults, contents: { highlights: { maxCharacters: 1_000 } } },
        signal,
      });
      return searchResult(parseExaApiSearch(answer.body), maxResults);
    },
  },
  fetch: {
    title: "Exa (API key)",
    description: "Uses EXA_API_KEY. About $1 per 1,000 pages; serves a cached copy when it has one.",
    async run(url, { key, signal }) {
      const answer = await request(`${EXA_API}/contents`, { vendor: "Exa", headers: { "x-api-key": key ?? "" }, json: { urls: [url], text: { maxCharacters: MAX_PAGE_CHARS } }, signal });
      return parseExaApiPage(answer.body, url);
    },
  },
};

// ── Parallel ───────────────────────────────────────────────────────────────────────────────

const PARALLEL_MCP = "https://mcp.parallel.ai/mcp";

/** A Parallel MCP answer's JSON: its structured content, else its text parsed. */
function parallelBody(structured: unknown, answer: string): Record<string, unknown> {
  if (structured !== undefined) return record(structured);
  try {
    return record(JSON.parse(answer));
  } catch {
    throw new WebProviderError(`Parallel sent an answer that is not JSON: ${answer.slice(0, 120)}`);
  }
}

export function parseParallelSearch(body: unknown): WebSearchSource[] {
  return list(record(body).results).flatMap((item) => {
    const entry = record(item);
    const excerpts = list(entry.excerpts).filter((excerpt): excerpt is string => typeof excerpt === "string");
    return source(text(entry.url), text(entry.title), excerpts.join(" … "), text(entry.publish_date));
  });
}

export function parseParallelPage(body: unknown, url: string): WebFetchResult {
  const answer = record(body);
  const page = record(list(answer.results)[0]);
  const content = text(page.full_content) ?? list(page.excerpts).filter((excerpt): excerpt is string => typeof excerpt === "string").join("\n\n");
  if (text(page.url) === undefined || content.trim() === "") {
    const failure = record(list(answer.errors)[0]);
    const why = [text(failure.error_type), typeof failure.http_status_code === "number" ? `HTTP ${failure.http_status_code}` : undefined].filter(Boolean).join(", ");
    throw new WebProviderError(`Parallel could not fetch the page${why ? ` (${why})` : ""}`);
  }
  return pageResult(text(page.url) ?? url, text(page.title), content);
}

/** Parallel correlates keyless requests by the session id it hands out (its free-tier rate limit). */
function parallelKeyless(): BundleWebProvider {
  let session: string | undefined;
  const call = async (tool: string, args: Record<string, unknown>, signal: AbortSignal) => {
    const answer = await callMcpTool(PARALLEL_MCP, tool, { ...args, ...(session ? { session_id: session } : {}) }, { vendor: "Parallel", signal });
    if (answer.isError) throw new WebProviderError(`Parallel: ${answer.text}`);
    const body = parallelBody(answer.structured, answer.text);
    session = text(body.session_id) ?? session;
    return body;
  };
  return {
    id: "parallel-keyless",
    vendor: VENDORS.parallel!,
    needsKey: false,
    search: {
      title: "Parallel (keyless)",
      description: "Free without a key, for light use.",
      async run(query, maxResults, { signal }) {
        return searchResult(parseParallelSearch(await call("web_search", { objective: query, search_queries: [query] }, signal)), maxResults);
      },
    },
    fetch: {
      title: "Parallel (keyless)",
      description: "Free without a key, for light use.",
      async run(url, { signal }) {
        return parseParallelPage(await call("web_fetch", { urls: [url], full_content: true }, signal), url);
      },
    },
  };
}

const PARALLEL_API = "https://api.parallel.ai/v1";

/** Parallel's search and extract APIs answer as its keyless server does, so the same parsers read them. */
const parallelApi: BundleWebProvider = {
  id: "parallel-api",
  vendor: VENDORS.parallel!,
  needsKey: true,
  search: {
    title: "Parallel (API key)",
    description: "Uses PARALLEL_API_KEY. About $1 per 1,000 searches.",
    async run(query, maxResults, { key, signal }) {
      const answer = await request(`${PARALLEL_API}/search`, {
        vendor: "Parallel",
        headers: { "x-api-key": key ?? "" },
        json: { search_queries: [query], mode: "fast", advanced_settings: { max_results: maxResults } },
        signal,
      });
      return searchResult(parseParallelSearch(answer.body), maxResults);
    },
  },
  fetch: {
    title: "Parallel (API key)",
    description: "Uses PARALLEL_API_KEY. About $1 per 1,000 pages.",
    async run(url, { key, signal }) {
      const answer = await request(`${PARALLEL_API}/extract`, {
        vendor: "Parallel",
        headers: { "x-api-key": key ?? "" },
        json: { urls: [url], advanced_settings: { full_content: { max_chars_per_result: MAX_PAGE_CHARS } } },
        signal,
      });
      return parseParallelPage(answer.body, url);
    },
  },
};

// ── Firecrawl ──────────────────────────────────────────────────────────────────────────────

const FIRECRAWL = "https://api.firecrawl.dev/v2";

export function parseFirecrawlSearch(body: unknown): WebSearchSource[] {
  return list(record(record(body).data).web).flatMap((item) => {
    const entry = record(item);
    return source(text(entry.url), text(entry.title), text(entry.description), undefined);
  });
}

export function parseFirecrawlPage(body: unknown, url: string): WebFetchResult {
  const data = record(record(body).data);
  const metadata = record(data.metadata);
  const content = text(data.markdown) ?? "";
  const status = typeof metadata.statusCode === "number" ? metadata.statusCode : 200;
  return pageResult(text(metadata.url) ?? text(metadata.sourceURL) ?? url, text(metadata.title), content, status);
}

/**
 * Firecrawl refuses a keyless caller over its daily cap, or from an address it does not serve, with
 * a sign-up link; that limits the keyless Web provider as a whole, whatever the status.
 */
export const firecrawlKeylessLimited = (status: number, body: unknown): boolean | undefined => {
  const answer = record(body);
  const refused = text(answer.signup_url) !== undefined || text(answer.signupUrl) !== undefined || /keyless|api key/iu.test(text(answer.error) ?? "");
  return [401, 402, 403, 429].includes(status) && refused ? true : undefined;
};

function firecrawl(keyed: boolean): BundleWebProvider {
  const name = keyed ? "Firecrawl (API key)" : "Firecrawl (keyless)";
  const limited = keyed ? undefined : firecrawlKeylessLimited;
  return {
    id: keyed ? "firecrawl-api" : "firecrawl-keyless",
    vendor: VENDORS.firecrawl!,
    needsKey: keyed,
    search: {
      title: name,
      description: keyed ? "Uses FIRECRAWL_API_KEY. A search costs 2 credits; 1,000 free credits a month." : "Free without a key, with a small daily limit per IP address.",
      async run(query, maxResults, { key, signal }) {
        const answer = await request(`${FIRECRAWL}/search`, { vendor: "Firecrawl", headers: bearer(key), json: { query, limit: maxResults }, signal, ...(limited ? { limited } : {}) });
        return searchResult(parseFirecrawlSearch(answer.body), maxResults);
      },
    },
    fetch: {
      title: name,
      description: keyed
        ? "Uses FIRECRAWL_API_KEY. Renders pages that need JavaScript and reads PDFs; a page costs 1 credit."
        : "Free without a key, with a small daily limit per IP address. Renders pages that need JavaScript and reads PDFs.",
      async run(url, { key, signal }) {
        const answer = await request(`${FIRECRAWL}/scrape`, { vendor: "Firecrawl", headers: bearer(key), json: { url, formats: ["markdown"], onlyMainContent: true }, signal, ...(limited ? { limited } : {}) });
        return parseFirecrawlPage(answer.body, url);
      },
    },
  };
}

// ── Keenable ───────────────────────────────────────────────────────────────────────────────

const KEENABLE = "https://api.keenable.ai/v1";
/** Keenable asks token-less callers to name their app; this is the Bundle's own name (ADR 33). */
const KEENABLE_TITLE = { "X-Keenable-Title": "paseo-harness" };

export function parseKeenableSearch(body: unknown): WebSearchSource[] {
  return list(record(body).results).flatMap((item) => {
    const entry = record(item);
    return source(text(entry.url), text(entry.title), text(entry.snippet) ?? text(entry.description), text(entry.published_at));
  });
}

/** Keenable's fetch: the page, or its own error, in `results[]` of an HTTP 200 answer. */
export function parseKeenablePage(body: unknown, url: string): WebFetchResult {
  const page = record(list(record(body).results)[0]);
  const content = text(page.content);
  if (content === undefined) {
    const failure = record(page.error);
    const why = [text(failure.code), typeof failure.status === "number" ? `HTTP ${failure.status}` : undefined].filter(Boolean).join(", ");
    throw new WebProviderError(`Keenable could not fetch the page${why ? ` (${why})` : ""}`);
  }
  const result = pageResult(text(page.url) ?? url, text(page.title), content);
  return page.truncated === true ? { ...result, truncated: true } : result;
}

/** Keenable's refusals that concern one site or an upstream source, not the Web provider as a whole. */
const KEENABLE_SITE_LIMITS = new Set(["public_domain_requires_api_key", "public_rate_limit_domain", "search_rate_limited", "fetch_rate_limited", "target_rate_limited"]);

const keenableLimited = (_status: number, body: unknown): boolean | undefined => (KEENABLE_SITE_LIMITS.has(text(record(body).code) ?? "") ? false : undefined);

function keenable(keyed: boolean): BundleWebProvider {
  const headers = (key: string | undefined): Record<string, string> => (keyed ? { ...KEENABLE_TITLE, "X-API-Key": key ?? "" } : KEENABLE_TITLE);
  const path = keyed ? "" : "/public";
  return {
    id: keyed ? "keenable-api" : "keenable-keyless",
    vendor: VENDORS.keenable!,
    needsKey: keyed,
    search: {
      title: keyed ? "Keenable (API key)" : "Keenable (keyless)",
      description: keyed
        ? "Uses KEENABLE_API_KEY. 100,000 free requests a month."
        : "Free without a key, at an hourly limit per IP address. Keenable logs and stores keyless queries.",
      async run(query, maxResults, { key, signal }) {
        const answer = await request(`${KEENABLE}/search${path}`, { vendor: "Keenable", headers: headers(key), json: { query, max_results: maxResults }, signal, limited: keenableLimited });
        return searchResult(parseKeenableSearch(answer.body), maxResults);
      },
    },
    fetch: {
      title: keyed ? "Keenable (API key)" : "Keenable (keyless)",
      description: keyed
        ? "Uses KEENABLE_API_KEY. 100,000 free requests a month, shared with search."
        : "Free without a key, at an hourly limit per IP address. Keenable logs and stores keyless URLs.",
      async run(url, { key, signal }) {
        const answer = await request(`${KEENABLE}/fetch${path}`, { vendor: "Keenable", headers: headers(key), json: { urls: [url] }, signal, limited: keenableLimited });
        return parseKeenablePage(answer.body, url);
      },
    },
  };
}

// ── Jina ───────────────────────────────────────────────────────────────────────────────────

const JINA_READER = "https://r.jina.ai/";
const JINA_SEARCH = "https://s.jina.ai/";

export function parseJinaPage(body: unknown, url: string): WebFetchResult {
  const data = record(record(body).data);
  const content = text(data.content) ?? "";
  const status = typeof data.httpStatus === "number" ? data.httpStatus : 200;
  return pageResult(text(data.finalUrl) ?? text(data.url) ?? url, text(data.title), content, status);
}

/** Jina's search with `X-Respond-With: no-content`: titles, URLs, and the search engine's snippets. */
export function parseJinaSearch(body: unknown): WebSearchSource[] {
  return list(record(body).data).flatMap((item) => {
    const entry = record(item);
    return source(text(entry.url), text(entry.title), text(entry.description), text(entry.date));
  });
}

/**
 * Jina Reader, sent the URL in a POST body so a query string reaches it intact. Without a format
 * header it returns the page's main content as Markdown; images are left out.
 */
const jinaRead = async (url: string, { key, signal }: VendorCall) => {
  const answer = await request(JINA_READER, { vendor: "Jina", headers: { ...bearer(key), "X-Retain-Images": "none" }, json: { url }, signal });
  return parseJinaPage(answer.body, url);
};

const jinaKeyless: BundleWebProvider = {
  id: "jina-keyless",
  vendor: VENDORS.jina!,
  needsKey: false,
  fetch: { title: "Jina Reader (keyless)", description: "Free without a key, 20 pages a minute per IP address.", run: jinaRead },
};

const jinaApi: BundleWebProvider = {
  id: "jina-api",
  vendor: VENDORS.jina!,
  needsKey: true,
  search: {
    title: "Jina (API key)",
    description: "Jina's search. Uses JINA_API_KEY; a search spends 10,000 tokens of Jina's allowance.",
    async run(query, maxResults, { key, signal }) {
      const answer = await request(JINA_SEARCH, { vendor: "Jina", headers: { ...bearer(key), "X-Respond-With": "no-content" }, json: { q: query, num: Math.min(maxResults, 20) }, signal });
      return searchResult(parseJinaSearch(answer.body), maxResults);
    },
  },
  fetch: { title: "Jina Reader (API key)", description: "Uses JINA_API_KEY: 500 pages a minute, each spending tokens of Jina's allowance.", run: jinaRead },
};

// ── Tavily ─────────────────────────────────────────────────────────────────────────────────

const TAVILY = "https://api.tavily.com";

export function parseTavilySearch(body: unknown): WebSearchSource[] {
  return list(record(body).results).flatMap((item) => {
    const entry = record(item);
    return source(text(entry.url), text(entry.title), text(entry.content), text(entry.published_date));
  });
}

/** Tavily's extract: the page's `raw_content`, or why not in `failed_results[]`. It gives no title. */
export function parseTavilyPage(body: unknown, url: string): WebFetchResult {
  const answer = record(body);
  const page = record(list(answer.results)[0]);
  const content = text(page.raw_content);
  if (content === undefined) {
    const failure = text(record(list(answer.failed_results)[0]).error);
    throw new WebProviderError(`Tavily could not fetch the page${failure ? ` (${failure})` : ""}`);
  }
  return pageResult(text(page.url) ?? url, undefined, content);
}

/** Tavily's 432 and 433: the plan's or pay-as-you-go limit is used up. */
const tavilyLimited = (status: number): boolean | undefined => (status === 432 || status === 433 ? true : undefined);

const tavily: BundleWebProvider = {
  id: "tavily",
  vendor: VENDORS.tavily!,
  needsKey: true,
  search: {
    title: "Tavily",
    description: "Uses TAVILY_API_KEY. A search costs 1 credit; Tavily gives 1,000 credits a month.",
    async run(query, maxResults, { key, signal }) {
      const answer = await request(`${TAVILY}/search`, {
        vendor: "Tavily",
        headers: bearer(key),
        json: { query, search_depth: "basic", max_results: Math.min(maxResults, 20), include_answer: false, include_raw_content: false },
        signal,
        limited: tavilyLimited,
      });
      return searchResult(parseTavilySearch(answer.body), maxResults);
    },
  },
  fetch: {
    title: "Tavily",
    description: "Uses TAVILY_API_KEY. Five pages cost 1 credit; failed pages are free.",
    async run(url, { key, signal }) {
      const answer = await request(`${TAVILY}/extract`, { vendor: "Tavily", headers: bearer(key), json: { urls: [url], extract_depth: "basic", format: "markdown" }, signal, limited: tavilyLimited });
      return parseTavilyPage(answer.body, url);
    },
  },
};

// ── Brave Search ───────────────────────────────────────────────────────────────────────────

const BRAVE = "https://api.search.brave.com/res/v1/web/search";

export function parseBraveSearch(body: unknown): WebSearchSource[] {
  return list(record(record(body).web).results).flatMap((item) => {
    const entry = record(item);
    return source(text(entry.url), text(entry.title), text(entry.description), text(entry.page_age));
  });
}

/**
 * Brave lists the per-second window, then the monthly one, in `X-RateLimit-Reset` (seconds from
 * now); a used-up monthly quota waits for the second.
 */
export function braveRetryAt(_status: number, body: unknown, now: number, headers: Headers): number | undefined {
  const windows = (headers.get("x-ratelimit-reset") ?? "").split(",").map((value) => Number(value.trim()));
  const monthly = text(record(record(body).error).code) === "QUOTA_LIMITED";
  const seconds = monthly ? windows[1] : windows[0];
  return seconds !== undefined && Number.isFinite(seconds) && seconds >= 0 ? now + seconds * 1000 : undefined;
}

const brave: BundleWebProvider = {
  id: "brave",
  vendor: VENDORS.brave!,
  needsKey: true,
  search: {
    title: "Brave Search",
    description: "Uses BRAVE_API_KEY. Brave gives $5 of credit a month.",
    async run(query, maxResults, { key, signal }) {
      const params = new URLSearchParams({ q: query, count: String(Math.min(maxResults, 20)), text_decorations: "false", result_filter: "web" });
      const answer = await request(`${BRAVE}?${params}`, { vendor: "Brave Search", headers: { "X-Subscription-Token": key ?? "" }, signal, retryAt: braveRetryAt });
      return searchResult(parseBraveSearch(answer.body), maxResults);
    },
  },
};

// ── TinyFish ───────────────────────────────────────────────────────────────────────────────

const TINYSEARCH = "https://api.search.tinyfish.ai/";
const TINYFETCH = "https://api.fetch.tinyfish.ai";

/** TinyFish's daily free allowance, once used up, comes back at midnight UTC. */
const tinyfishRetryAt = (_status: number, body: unknown, now: number) => {
  const error = record(record(body).error);
  return text(record(error.details).reason) === "free_allowance_exhausted" || text(error.code) === "FREE_ALLOWANCE_EXHAUSTED" ? nextUtcMidnight(now) : undefined;
};

export function parseTinySearch(body: unknown): WebSearchSource[] {
  return list(record(body).results).flatMap((item) => {
    const entry = record(item);
    return source(text(entry.url), text(entry.title), text(entry.snippet), text(entry.date));
  });
}

export function parseTinyFetch(body: unknown, url: string): WebFetchResult {
  const answer = record(body);
  const page = record(list(answer.results)[0]);
  const content = text(page.text);
  if (content === undefined) {
    const failure = record(list(answer.errors)[0]);
    throw new WebProviderError(`TinyFetch could not fetch the page${text(failure.error) ? ` (${text(failure.error)})` : ""}`);
  }
  return pageResult(text(page.final_url) ?? text(page.url) ?? url, text(page.title), content);
}

const tinyfish: BundleWebProvider = {
  id: "tinyfish",
  vendor: VENDORS.tinyfish!,
  needsKey: true,
  search: {
    title: "TinySearch",
    description: "TinyFish's search. Uses TINYFISH_API_KEY; free up to 30 searches a minute.",
    async run(query, maxResults, { key, signal }) {
      const answer = await request(`${TINYSEARCH}?${new URLSearchParams({ query })}`, { vendor: "TinySearch", headers: { "X-API-Key": key ?? "" }, signal, retryAt: tinyfishRetryAt });
      return searchResult(parseTinySearch(answer.body), maxResults);
    },
  },
  fetch: {
    title: "TinyFetch",
    description: "TinyFish's fetch. Uses TINYFISH_API_KEY; free up to 1,000 pages a day. Reads PDFs.",
    async run(url, { key, signal }) {
      const answer = await request(TINYFETCH, { vendor: "TinyFetch", headers: { "X-API-Key": key ?? "" }, json: { urls: [url], format: "markdown" }, signal, retryAt: tinyfishRetryAt });
      return parseTinyFetch(answer.body, url);
    },
  },
};

/** Every Web provider the Bundle registers (ADR 33). Each call gives fresh per-process state. */
export function bundleWebProviders(): BundleWebProvider[] {
  return [exaKeyless, parallelKeyless(), firecrawl(false), keenable(false), jinaKeyless, tinyfish, tavily, brave, exaApi, parallelApi, firecrawl(true), keenable(true), jinaApi];
}
