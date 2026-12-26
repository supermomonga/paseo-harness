/**
 * The rules of Model Routers (ADR 35) that the Bundle, which routes requests, and the Provider
 * Plugin, which shares what agents learn and shows it, apply alike: the Routers' types and plain
 * functions over them, free of Node.js so the plugin's screens can use them too.
 */

/** The dsh provider route that serves every Model Router: a Router's model ID is `router/<id>`. */
export const ROUTER_PROVIDER = "router";

/** The thinking option that sends each Route the level the Router sets for it. */
export const ROUTER_DEFAULT_THINKING = "default";

/** When an agent goes back to a Route above the one serving it: at its next request, or at its next turn. */
export type RouterReturn = "request" | "turn";

/** One Route of a Model Router, in priority order. */
export interface RouterRoute {
  provider: string;
  model: string;
  enabled: boolean;
  /**
   * The reasoning level this Route gets with Router Default, or when the agent's level is not one
   * of this Route's. `default` is the model's own default.
   */
  effort: string;
}

/** A Model Router: a named list of Routes that serve one model choice, the first available first. */
export interface RouterConfig {
  /** Fixed when the Router is created; the model ID is `router/<id>`. */
  id: string;
  name: string;
  returnTo: RouterReturn;
  routes: RouterRoute[];
  /**
   * Keeps the Router's Routes, switched on or off, out of the model picker as models of their own
   * (ADR 36). Absent means false.
   */
  hideRoutes?: boolean;
}

/**
 * A Route, or every Route of a provider, that a Router passes over until `until` (epoch ms): it
 * reported a used-up quota or credit, or kept failing after its retries.
 */
export interface RouteBlock {
  /** `provider` for a used-up quota or credit of the whole account; `route` for one model. */
  scope: "provider" | "route";
  provider: string;
  /** The model, for a `route` block. */
  model?: string;
  until: number;
  /** Why, in English, such as "quota exceeded" or "rate limited after 5 retries". */
  reason: string;
  /** The dsh failure code behind it. */
  code?: string;
  /** When it was learned (epoch ms). */
  at: number;
}

/** A usage reading as the rules read it: the protocol's QuotaReading, or the screens' view of one. */
export interface UsageReading {
  provider: string;
  observedAt: string;
  result:
    | {
        status: "available";
        windows: ReadonlyArray<{
          id: string;
          label: string;
          shortLabel?: string | undefined;
          usedPct?: number | undefined;
          limited: boolean;
          resetsAt?: string | undefined;
          summary?: boolean | undefined;
        }>;
        balances?: ReadonlyArray<{ label?: string | undefined; remaining: number; unit?: string | undefined }> | undefined;
      }
    | { status: "not-configured" | "rejected" | "error" };
}

/** What every agent has learned about the Routes: rests that failures left, and the latest usage readings. */
export interface SharedRouteState {
  blocks: readonly RouteBlock[];
  readings: readonly UsageReading[];
}

/** How long a Route rests after a used-up quota or credit when nothing says when it resets. */
export const QUOTA_COOLDOWN_MS = 10 * 60_000;
/** How long a Route rests after a temporary failure outlasts its retries, when the provider gives no time. */
export const TRANSIENT_COOLDOWN_MS = 60_000;

/** A Router's ID: the part of its model ID after `router/`. */
const ROUTER_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/u;
const MAX_NAME = 80;
/** At most this many Routers, and this many Routes in one. */
export const MAX_ROUTERS = 64;
export const MAX_ROUTES = 32;

/** Why a new Router's ID cannot be used, or undefined. */
export function routerIdProblem(id: string, taken: readonly string[]): string | undefined {
  if (id === "") return "Enter an ID.";
  if (!ROUTER_ID.test(id)) return "Use 1-64 lowercase letters, digits, dots, underscores, or dashes, starting with a letter or digit.";
  if (taken.includes(id)) return "Another Router uses this ID.";
  return undefined;
}

/** Why a Router's name cannot be used, or undefined. */
export function routerNameProblem(name: string): string | undefined {
  const trimmed = name.trim();
  if (trimmed === "") return "Enter a name.";
  if (trimmed.length > MAX_NAME) return `Use at most ${MAX_NAME} characters.`;
  return undefined;
}

/** An ID for a new Router, from its name: "DeepSeek V4.1 Flash Router" → "deepseek-v4.1-flash-router". */
export function suggestRouterId(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9._-]+/gu, "-")
    .replace(/^[^a-z0-9]+/u, "")
    .replace(/-+$/u, "")
    .slice(0, 64);
}

/** Why a set of Routers cannot be saved, or undefined. Checked by the Bundle before it writes. */
export function routersProblem(routers: readonly RouterConfig[]): string | undefined {
  if (routers.length > MAX_ROUTERS) return `There can be at most ${MAX_ROUTERS} Routers.`;
  const seen = new Set<string>();
  for (const router of routers) {
    const idProblem = routerIdProblem(router.id, [...seen]);
    if (idProblem) return `Router "${router.id}": ${idProblem}`;
    seen.add(router.id);
    const nameProblem = routerNameProblem(router.name);
    if (nameProblem) return `Router "${router.id}": ${nameProblem}`;
    if (router.returnTo !== "request" && router.returnTo !== "turn") return `Router "${router.id}" goes back at an unknown time.`;
    if (router.routes.length > MAX_ROUTES) return `Router "${router.id}" can hold at most ${MAX_ROUTES} Routes.`;
    const routes = new Set<string>();
    for (const route of router.routes) {
      if (!route.provider || !route.model || route.provider === "router") return `Router "${router.id}" has a malformed Route.`;
      const key = routeKey(route);
      if (routes.has(key)) return `Router "${router.id}" lists ${key} twice.`;
      routes.add(key);
      if (typeof route.effort !== "string" || route.effort === "") return `Router "${router.id}" has a Route without a reasoning level.`;
    }
  }
  return undefined;
}

export const routeKey = (route: { provider: string; model: string }): string => `${route.provider}/${route.model}`;

/**
 * The Routes that Routers set to hide their Routes keep out of the model picker (ADR 36), by
 * `provider/model`, each with the ID of the first such Router that holds it.
 */
export function hiddenRoutes(routers: readonly RouterConfig[]): Map<string, string> {
  const hidden = new Map<string, string>();
  for (const router of routers) {
    if (router.hideRoutes !== true) continue;
    for (const route of router.routes) if (!hidden.has(routeKey(route))) hidden.set(routeKey(route), router.id);
  }
  return hidden;
}

// --- failures ---------------------------------------------------------------------------------

/** A dsh failure, as a stream's terminal chunk carries it. */
export interface RouteFailure {
  code: string;
  message: string;
  providerRetryAfterMs?: number;
}

/** Codes that say the account's quota or credit is used up: the next Route takes over at once. */
const QUOTA_CODES: ReadonlySet<string> = new Set(["QUOTA", "ACCOUNT_QUOTA"]);
/** Temporary failures: the Route's own retry policy runs first, then the next Route takes over. */
const TRANSIENT_CODES: ReadonlySet<string> = new Set([
  "RATE_LIMIT",
  "SERVER",
  "TIMEOUT",
  "TRANSPORT",
  "EMPTY_RESPONSE",
  "STREAM_CLOSED",
  "MALFORMED_RESPONSE",
  "INVALID_TOOL_ARGUMENTS",
]);
/** The Route cannot serve here at all, such as one with no key: skipped for the request, without a rest. */
const UNUSABLE_CODES: ReadonlySet<string> = new Set(["MISSING_CREDENTIAL", "NO_ADAPTER", "NO_CREDENTIAL_STORE", "UNKNOWN_MODEL", "ACCOUNT_SIGN_IN_REQUIRED"]);

/**
 * What a Router does after a Route fails before answering: `quota` and `transient` move on and
 * rest the Route, `unusable` and `unfit` move on for this request only, `abort` stops, and
 * `fail` hands the failure to the agent, as for an authentication error (no fallback hides it).
 */
export type FailureKind = "quota" | "transient" | "unusable" | "unfit" | "abort" | "fail";

export function failureKind(code: string): FailureKind {
  if (code === "ABORTED") return "abort";
  if (QUOTA_CODES.has(code)) return "quota";
  if (TRANSIENT_CODES.has(code) || /^HTTP_5\d\d$/u.test(code)) return "transient";
  if (UNUSABLE_CODES.has(code)) return "unusable";
  if (code === "CONTEXT_WINDOW_EXCEEDED") return "unfit";
  return "fail";
}

/**
 * The block a failure leaves. A used-up quota or credit rests the whole provider, since accounts
 * share it; a temporary failure rests the one Route. The rest lasts until the usage reading's
 * reset, else the provider's Retry-After, else the default cooldown.
 */
export function failureBlock(
  route: { provider: string; model: string },
  failure: RouteFailure,
  kind: "quota" | "transient",
  now: number,
  options: { readingUntil?: number; retries?: number } = {},
): RouteBlock {
  const retryAfter = failure.providerRetryAfterMs !== undefined && failure.providerRetryAfterMs > 0 ? now + failure.providerRetryAfterMs : undefined;
  const until = options.readingUntil ?? retryAfter ?? now + (kind === "quota" ? QUOTA_COOLDOWN_MS : TRANSIENT_COOLDOWN_MS);
  const quota = kind === "quota" || options.readingUntil !== undefined;
  const retried = options.retries ? ` after ${options.retries} ${options.retries === 1 ? "retry" : "retries"}` : "";
  return {
    scope: quota ? "provider" : "route",
    provider: route.provider,
    ...(quota ? {} : { model: route.model }),
    until: Math.max(until, now + 1_000),
    reason: quota ? "quota or credit used up" : `${failure.code.toLowerCase().replace(/_/gu, " ")}${retried}`,
    code: failure.code,
    at: now,
  };
}

const blockKey = (block: RouteBlock) => `${block.scope}:${block.provider}:${block.model ?? ""}`;

/** The blocks still in force with one more, keeping the later end where two cover the same Route or provider. */
export function mergeBlocks(blocks: readonly RouteBlock[], added: readonly RouteBlock[], now: number): RouteBlock[] {
  const merged = new Map<string, RouteBlock>();
  for (const block of [...blocks, ...added]) {
    if (block.until <= now) continue;
    const key = blockKey(block);
    const current = merged.get(key);
    if (current === undefined || block.until > current.until) merged.set(key, block);
  }
  return [...merged.values()];
}

// --- availability -----------------------------------------------------------------------------

export interface Availability {
  ready: boolean;
  /** When a blocked Route recovers (epoch ms). */
  until?: number;
  reason?: string;
}

/**
 * Whether a usage reading says the Route cannot serve now, and until when. A limit applies to
 * every model unless it names one (`model:<id>:…`); a limit whose reset time has passed counts as
 * recovered without waiting for the next reading. Experiential Labs accounts without plan limits
 * run on credit alone, so an empty balance stops them.
 */
export function readingBlock(reading: UsageReading | undefined, model: string, now: number): { until: number; reason: string } | undefined {
  if (reading?.result.status !== "available") return undefined;
  const observed = Date.parse(reading.observedAt) || now;
  let found: { until: number; reason: string } | undefined;
  const consider = (until: number, reason: string) => {
    if (until > now && (found === undefined || until > found.until)) found = { until, reason };
  };
  const planWide = reading.result.windows.filter((window) => !window.id.startsWith("model:") && window.id !== "free-today" && window.id !== "cycle");
  for (const window of reading.result.windows) {
    // The free models' allowance cannot be told apart by model, and Experiential Labs' billing cycle is for
    // reference only, so they never block.
    if (window.id === "free-today" || window.id === "cycle") continue;
    if (window.id.startsWith("model:") && window.id.split(":")[1] !== model) continue;
    if (!window.limited) continue;
    const reset = window.resetsAt ? Date.parse(window.resetsAt) : Number.NaN;
    if (Number.isFinite(reset) && reset <= now) continue;
    consider(Number.isFinite(reset) ? reset : observed + QUOTA_COOLDOWN_MS, `${window.label} reached`);
  }
  if (reading.provider === "explabs" && planWide.length === 0)
    for (const balance of reading.result.balances ?? []) if (balance.remaining <= 0) consider(observed + QUOTA_COOLDOWN_MS, "no credit left");
  return found;
}

/** Whether a Route can serve now, from the shared blocks and its provider's latest usage reading. */
export function routeAvailability(route: { provider: string; model: string }, shared: SharedRouteState, now: number): Availability {
  let found: { until: number; reason: string } | undefined;
  for (const block of shared.blocks) {
    if (block.until <= now || block.provider !== route.provider) continue;
    if (block.scope === "route" && block.model !== route.model) continue;
    if (found === undefined || block.until > found.until) found = { until: block.until, reason: block.reason };
  }
  const reading = shared.readings.find((candidate) => candidate.provider === route.provider);
  const limited = readingBlock(reading, route.model, now);
  if (limited && (found === undefined || limited.until > found.until)) found = limited;
  return found ? { ready: false, until: found.until, reason: found.reason } : { ready: true };
}

/** The level a Route gets: the agent's when the Route takes it, else the Router's for the Route, else the model's default (undefined). */
export function effortFor(route: Pick<RouterRoute, "effort">, requested: string | undefined, efforts: readonly string[]): string | undefined {
  if (requested !== undefined && requested !== "default" && efforts.includes(requested)) return requested;
  if (route.effort !== "default" && efforts.includes(route.effort)) return route.effort;
  return undefined;
}

/** A wait in words, such as "2h 13m" or "under a minute". */
export function waitText(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return "under a minute";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return minutes % 60 === 0 ? `${hours}h` : `${hours}h ${minutes % 60}m`;
  const days = Math.floor(hours / 24);
  return hours % 24 === 0 ? `${days}d` : `${days}d ${hours % 24}h`;
}
