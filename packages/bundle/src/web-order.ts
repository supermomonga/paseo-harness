/**
 * The walk behind the Bundle's web service (ADR 32): the switched-on Web providers of the search
 * or fetch order are tried in turn, and the next one takes over after an error or a result that
 * does not count, such as an empty one. Every Web provider passed over is named in the result.
 * Kept free of dsh so it can be tested on its own.
 */

export type WebCapability = "search" | "fetch";

/** One row of the search order or the fetch order. */
export interface WebEntry {
  readonly id: string;
  readonly enabled: boolean;
}

/** Direct fetch: dsh's anonymous local fetcher, the only Web provider internal URLs may reach (ADR 34). */
export const DIRECT_FETCH_ID = "http";

/** dsh Web's names for the Web providers dsh ships, which declare none (ADR 23). */
export const DSH_PROVIDER_TITLES: Readonly<Record<string, string>> = {
  [DIRECT_FETCH_ID]: "Direct fetch",
  "deepseek-official": "DeepSeek server-side search",
  "deepseek-search-api": "DeepSeek Search API",
  "deepseek-fetch-api": "DeepSeek Fetch API",
};

/** The default search order (ADR 33): keyless first, DeepSeek's last and off. */
export const DEFAULT_SEARCH_ORDER: readonly WebEntry[] = [
  ...["exa-keyless", "parallel-keyless", "keenable-keyless", "firecrawl-keyless"].map((id) => ({ id, enabled: true })),
  ...["tinyfish", "tavily", "brave"].map((id) => ({ id, enabled: true })),
  ...["exa-api", "parallel-api", "firecrawl-api", "keenable-api", "jina-api"].map((id) => ({ id, enabled: true })),
  ...["deepseek-search-api", "deepseek-official"].map((id) => ({ id, enabled: false })),
];

/** The default fetch order (ADR 33): Direct fetch, then keyless, DeepSeek's last and off. */
export const DEFAULT_FETCH_ORDER: readonly WebEntry[] = [
  { id: DIRECT_FETCH_ID, enabled: true },
  ...["jina-keyless", "exa-keyless", "parallel-keyless", "firecrawl-keyless", "keenable-keyless"].map((id) => ({ id, enabled: true })),
  ...["tinyfish", "tavily"].map((id) => ({ id, enabled: true })),
  ...["jina-api", "exa-api", "parallel-api", "firecrawl-api", "keenable-api"].map((id) => ({ id, enabled: true })),
  { id: "deepseek-fetch-api", enabled: false },
];

/** Timeout defaults and bounds, in milliseconds (ADR 32). */
export const WEB_TIMEOUTS = {
  searchMs: 15_000,
  searchTotalMs: 60_000,
  fetchMs: 30_000,
  fetchTotalMs: 120_000,
  /** The Built-in tools tab accepts 1 second to 5 minutes per Web provider, and up to 10 minutes in all. */
  minMs: 1_000,
  maxPerProviderMs: 300_000,
  maxTotalMs: 600_000,
} as const;

/** How long a Web provider that reported a limit without saying until when is passed over. */
export const DEFAULT_COOLDOWN_MS = 10 * 60_000;

/**
 * The order as the settings screen and the walk see it: the saved rows, each id once, then every
 * registered Web provider the rows do not name, switched off.
 */
export function effectiveOrder(saved: readonly WebEntry[] | undefined, registered: readonly string[], fallback: readonly WebEntry[]): WebEntry[] {
  const seen = new Set<string>();
  const order: WebEntry[] = [];
  for (const entry of saved ?? fallback) {
    if (typeof entry?.id !== "string" || seen.has(entry.id)) continue;
    seen.add(entry.id);
    order.push({ id: entry.id, enabled: entry.enabled !== false });
  }
  for (const id of registered) if (!seen.has(id)) order.push({ id, enabled: false });
  return order;
}

/** Web providers passed over while a list is walked, kept per list row for the life of the process. */
export class Cooldowns {
  private readonly until = new Map<string, number>();

  constructor(private readonly now: () => number = Date.now) {}

  /** When the row may be tried again, or undefined when it may be tried now. */
  get(key: string): number | undefined {
    const at = this.until.get(key);
    if (at === undefined) return undefined;
    if (at <= this.now()) {
      this.until.delete(key);
      return undefined;
    }
    return at;
  }

  set(key: string, at: number): void {
    if (at > this.now()) this.until.set(key, Math.max(at, this.until.get(key) ?? 0));
  }
}

/** A Web provider as the walk sees it; dsh's own and the Bundle's have this shape. */
export interface Walkable {
  readonly id: string;
  readonly title?: string;
  available(): boolean;
  ready?(llmProvider: string | undefined): Promise<boolean>;
}

/** A Web provider the walk passed over, and why. */
export interface Skip {
  readonly title: string;
  readonly reason: string;
}

/** What a failed attempt says about its Web provider. */
export interface Failure {
  readonly reason: string;
  /** Set when the Web provider reported a rate limit or a used-up allowance: when to try it again. */
  readonly retryAt?: number;
}

const LIMIT_WORDS = /\b429\b|rate[ -]?limit|too many requests|quota|allowance/iu;
const MAX_REASON_CHARS = 200;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * What an error thrown by a Web provider says. The Bundle's Web providers set `retryAt` or
 * `limited`; for dsh's own, whose errors carry neither, a rate limit is read from the message.
 */
export function describeFailure(error: unknown, now: number): Failure {
  const record = (error ?? {}) as { retryAt?: unknown; limited?: unknown };
  const message = messageOf(error).replace(/\s+/gu, " ").trim();
  const reason = message.length > MAX_REASON_CHARS ? `${message.slice(0, MAX_REASON_CHARS - 1)}…` : message || "failed";
  if (typeof record.retryAt === "number" && Number.isFinite(record.retryAt)) return { reason, retryAt: Math.max(record.retryAt, now + 1_000) };
  // The Bundle's Web providers say whether a refusal limits them; others, such as dsh's, are read by their words.
  if (record.limited === true || (typeof record.limited !== "boolean" && LIMIT_WORDS.test(message))) return { reason, retryAt: now + DEFAULT_COOLDOWN_MS };
  return { reason };
}

/** Thrown by the walk when the caller aborted it. */
export class WalkAborted extends Error {
  constructor() {
    super("aborted");
  }
}

/** Thrown by the walk when no Web provider served, with every reason. */
export class WalkFailed extends Error {
  constructor(
    readonly capability: WebCapability,
    readonly skipped: readonly Skip[],
  ) {
    super(
      skipped.length === 0
        ? `No web provider is switched on for ${capability}. Switch one on in the Built-in tools tab of the paseo-harness settings.`
        : `No web provider could ${capability}. ${skipNote(skipped)}`,
    );
  }
}

export interface WalkOptions<P extends Walkable, R> {
  readonly capability: WebCapability;
  readonly order: readonly WebEntry[];
  readonly providers: ReadonlyMap<string, P>;
  /** The route of the model request served, which DeepSeek's Web providers authenticate for. */
  readonly route: string | undefined;
  readonly signal: AbortSignal | undefined;
  readonly perProviderMs: number;
  readonly totalMs: number;
  readonly cooldowns: Cooldowns;
  readonly now?: () => number;
  /** Why a row is passed over before it is tried (internal URLs, ADR 34). */
  readonly exclude?: (id: string) => string | undefined | Promise<string | undefined>;
  readonly attempt: (provider: P, signal: AbortSignal) => Promise<R>;
  /** Why a result does not count, so the walk moves on: an empty result, a blocked page. */
  readonly rejects: (result: R) => string | undefined;
}

export type WalkOutcome<R> =
  | { readonly served: true; readonly result: R; readonly by: string; readonly skipped: readonly Skip[] }
  /** Nothing served, but a Web provider answered: the first such answer, for the caller to return. */
  | { readonly served: false; readonly result: R; readonly skipped: readonly Skip[] };

/** A Web provider's display name: its own, dsh Web's, or its id. */
export const titleOf = (provider: { readonly title?: string } | undefined, id: string) => provider?.title ?? DSH_PROVIDER_TITLES[id] ?? id;

const clock = (at: number) => new Date(at).toISOString().slice(11, 16);

/** Rejects when the signal aborts, so a Web provider that ignores its signal cannot hold the walk. */
function abortion(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    if (signal.aborted) reject(signal.reason);
    else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

/** Tries the switched-on rows in order until one serves (ADR 32). */
export async function walk<P extends Walkable, R>(options: WalkOptions<P, R>): Promise<WalkOutcome<R>> {
  const now = options.now ?? Date.now;
  const started = now();
  const skipped: Skip[] = [];
  let answered: { result: R } | undefined;
  const rows = options.order.filter((entry) => entry.enabled);
  for (const [index, entry] of rows.entries()) {
    if (options.signal?.aborted) throw new WalkAborted();
    const provider = options.providers.get(entry.id);
    const title = titleOf(provider, entry.id);
    if (provider === undefined) {
      skipped.push({ title, reason: "not loaded" });
      continue;
    }
    const excluded = await options.exclude?.(entry.id);
    if (excluded !== undefined) {
      skipped.push({ title, reason: excluded });
      continue;
    }
    const key = `${options.capability}:${entry.id}`;
    const coolingUntil = options.cooldowns.get(key);
    if (coolingUntil !== undefined) {
      skipped.push({ title, reason: `limited until ${clock(coolingUntil)} UTC` });
      continue;
    }
    let usable: boolean;
    try {
      usable = provider.available() && ((await provider.ready?.(options.route)) ?? true);
    } catch {
      usable = false;
    }
    if (!usable) {
      skipped.push({ title, reason: "no API key" });
      continue;
    }
    const left = options.totalMs - (now() - started);
    if (left <= 0) {
      const rest = rows.length - index;
      skipped.push({ title: rest === 1 ? title : `${title} and ${rest - 1} more`, reason: `not tried: the ${options.capability} time limit ran out` });
      break;
    }
    const budget = Math.min(options.perProviderMs, left);
    const timer = AbortSignal.timeout(budget);
    const signal = options.signal ? AbortSignal.any([options.signal, timer]) : timer;
    let result: R;
    try {
      result = await Promise.race([options.attempt(provider, signal), abortion(signal)]);
    } catch (error) {
      if (options.signal?.aborted) throw new WalkAborted();
      if (timer.aborted) {
        skipped.push({ title, reason: `timed out after ${Math.round(budget / 1000)} s` });
        continue;
      }
      const failure = describeFailure(error, now());
      if (failure.retryAt !== undefined) options.cooldowns.set(key, failure.retryAt);
      skipped.push({ title, reason: failure.reason });
      continue;
    }
    const rejected = options.rejects(result);
    if (rejected === undefined) return { served: true, result, by: title, skipped };
    skipped.push({ title, reason: rejected });
    answered ??= { result };
  }
  if (answered !== undefined) return { served: false, result: answered.result, skipped };
  throw new WalkFailed(options.capability, skipped);
}

/** "Skipped: A (no API key); B, C (HTTP 429)": rows with the same reason share one entry. */
export function skipNote(skipped: readonly Skip[]): string {
  if (skipped.length === 0) return "";
  const byReason = new Map<string, string[]>();
  for (const skip of skipped) byReason.set(skip.reason, [...(byReason.get(skip.reason) ?? []), skip.title]);
  return `Skipped: ${[...byReason].map(([reason, titles]) => `${titles.join(", ")} (${reason})`).join("; ")}.`;
}

/** The line a result carries about who served it and who was passed over (ADR 32). */
export function servedNote(capability: WebCapability, outcome: WalkOutcome<unknown>): string {
  const verb = capability === "search" ? "Searched" : "Fetched";
  const head = outcome.served ? `${verb} with ${outcome.by}.` : `No web provider returned a usable result.`;
  const tail = skipNote(outcome.skipped);
  return tail ? `${head} ${tail}` : head;
}

/** Why a search result does not count: it has no sources and no text. */
export function searchRejection(result: { readonly content?: string; readonly sources: readonly unknown[] }): string | undefined {
  return result.sources.length === 0 && !result.content?.trim() ? "no results" : undefined;
}

/**
 * Why a fetched page does not count (ADR 33): a block or a server failure (403, 429, 5xx), or no
 * text. 404 and 410 count, because every other Web provider would see the same.
 */
export function fetchRejection(result: { readonly statusCode: number; readonly body: { readonly kind: string; readonly content: string } }): string | undefined {
  if (result.statusCode === 403 || result.statusCode === 429 || result.statusCode >= 500) return `HTTP ${result.statusCode}`;
  const text = result.body.kind === "html" ? visibleText(result.body.content) : result.body.content;
  return text.trim() === "" ? "empty page" : undefined;
}

/** The text of an HTML page, roughly: without scripts, styles, tags, and entities. */
function visibleText(html: string): string {
  return html
    .replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1\s*>/giu, " ")
    .replace(/<[^>]*>/gu, " ")
    .replace(/&(?:nbsp|#160|#xa0);/giu, " ");
}
