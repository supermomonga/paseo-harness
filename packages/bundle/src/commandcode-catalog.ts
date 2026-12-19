import { keyId, readCache, writeCache } from "./harness-cache.js";
import { proxyRouteHeaders } from "./provider-proxy.js";

/**
 * Command Code's model catalog and subscription plans, shared by the `commandcode` route, the
 * Models tab's model picker, and the usage reading (ADR 19, ADR 20). Both are cached in the
 * Harness Home, so a short-lived dsh process rarely waits on the network.
 */

export const API_ROOT = "https://api.commandcode.ai";
export const OPENAI_BASE = `${API_ROOT}/provider/v1`;
export const KEY_REFS = ["COMMANDCODE_API_KEY", "COMMAND_CODE_API_KEY"];
const USER_AGENT = "paseo-harness";
const FETCH_TIMEOUT_MS = 8_000;
const DEFAULT_REFRESH_SECONDS = 900;
/** Bumped when the cached shape changes, so an older cache is fetched again. */
const CATALOG_FORMAT = 2;
/** How long a plan reading is used before it is read again. */
export const PLAN_FRESH_MS = 30 * 60_000;

// --- catalog ----------------------------------------------------------------------------------

/** One model of Command Code's client catalog, as paseo-harness uses it. */
export interface CatalogModel {
  id: string;
  name: string;
  contextWindow: number;
  maxOutputTokens?: number;
  input: Array<"text" | "image">;
  efforts: string[];
  zdr: boolean;
  hidden: boolean;
  /** The lowest plan that includes the model; null when no plan does. */
  minimumPlan?: string | null;
  /** "premium" or "opensource", which decides plan access when no minimum plan is given. */
  category?: string;
  endpoints?: string[];
  pricing?: { input: number; output: number; cacheRead: number; cacheWrite: number };
}

export interface Catalog {
  format?: number;
  fetchedAt: number;
  refreshAfterSeconds: number;
  models: CatalogModel[];
}

type Json = Record<string, unknown>;
const num = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

/** Joins the client catalog (`?view=client`) with the plain listing's supported endpoints. */
export function parseCatalog(client: unknown, plain: unknown, now = Date.now()): Catalog {
  const data = (client as { data?: unknown })?.data;
  if (!Array.isArray(data)) throw new Error("Command Code's model catalog has no data array");
  const endpoints = new Map<string, string[]>();
  for (const entry of ((plain as { data?: unknown })?.data as Json[] | undefined) ?? [])
    if (typeof entry?.id === "string" && Array.isArray(entry.supported_endpoints)) endpoints.set(entry.id, entry.supported_endpoints.filter((path): path is string => typeof path === "string"));
  const models: CatalogModel[] = [];
  for (const entry of data as Json[]) {
    const id = entry?.id;
    const contextWindow = num(entry?.context_length);
    if (typeof id !== "string" || id === "" || contextWindow === undefined || contextWindow <= 0) continue;
    const display = (entry.display ?? {}) as Json;
    const pricing = (entry.pricing ?? {}) as Json;
    const inputs = Array.isArray(entry.inputModalities) ? entry.inputModalities.filter((type): type is "text" | "image" => type === "text" || type === "image") : [];
    models.push({
      id,
      name: typeof display.label === "string" && display.label !== "" ? display.label : typeof entry.name === "string" ? entry.name : id,
      contextWindow,
      ...(num(entry.maxOutputTokens) !== undefined ? { maxOutputTokens: num(entry.maxOutputTokens)! } : {}),
      input: inputs.length > 0 ? inputs : ["text"],
      efforts: Array.isArray(entry.reasoningEfforts) ? entry.reasoningEfforts.filter((level): level is string => typeof level === "string") : [],
      zdr: entry.zdr === true,
      hidden: entry.hidden === true,
      ...(typeof entry.minimumPlan === "string" || entry.minimumPlan === null ? { minimumPlan: entry.minimumPlan } : {}),
      ...(typeof entry.category === "string" ? { category: entry.category } : {}),
      ...(endpoints.has(id) ? { endpoints: endpoints.get(id)! } : {}),
      ...(num(pricing.inputCost) !== undefined
        ? { pricing: { input: num(pricing.inputCost)!, output: num(pricing.outputCost) ?? 0, cacheRead: num(pricing.cacheReadCost) ?? 0, cacheWrite: num(pricing.cacheWriteCost) ?? 0 } }
        : {}),
    });
  }
  const refresh = num((client as Json).refreshAfterSeconds);
  return { format: CATALOG_FORMAT, fetchedAt: now, refreshAfterSeconds: refresh && refresh > 0 ? refresh : DEFAULT_REFRESH_SECONDS, models };
}

async function fetchJson(url: string, headers: Record<string, string> = {}): Promise<unknown> {
  // Command Code's proxy, if the user set one, carries these requests too (ADR 26).
  const response = await fetch(url, {
    headers: { accept: "application/json", "user-agent": USER_AGENT, ...proxyRouteHeaders("commandcode"), ...headers },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) throw Object.assign(new Error(`${url} answered ${response.status}`), { status: response.status });
  return response.json();
}

/** Command Code's catalog: fetched when the cached copy is due, else the cache. Never throws. */
export async function loadCatalog(log: (message: string) => void): Promise<Catalog | undefined> {
  if (process.env.PASEO_HARNESS_COMMANDCODE_CATALOG === "off") return undefined;
  const stored = (await readCache("commandcode-catalog.json")) as Catalog | undefined;
  const cached = stored && stored.format === CATALOG_FORMAT && Array.isArray(stored.models) && typeof stored.fetchedAt === "number" ? stored : undefined;
  if (cached && Date.now() - cached.fetchedAt < cached.refreshAfterSeconds * 1000) return cached;
  try {
    const [client, plain] = await Promise.all([fetchJson(`${OPENAI_BASE}/models?view=client`), fetchJson(`${OPENAI_BASE}/models`).catch(() => undefined)]);
    const catalog = parseCatalog(client, plain);
    await writeCache("commandcode-catalog.json", catalog).catch(() => undefined);
    return catalog;
  } catch (error) {
    log(`Command Code's model catalog could not be fetched${cached ? "; using the cached copy" : ""}: ${error instanceof Error ? error.message : String(error)}`);
    return cached;
  }
}

// --- plans ------------------------------------------------------------------------------------

/** Command Code's plans from the lowest to the highest, as its CLI ranks them. */
export const PLAN_ORDER = [
  "individual-go",
  "individual-go-v1",
  "individual-goat",
  "individual-pro",
  "individual-pro-v1",
  "individual-provider",
  "individual-max",
  "individual-ultra",
  "teams-pro",
] as const;

const OPEN = ["opensource"];
const ALL = ["premium", "opensource"];
/** The model categories each plan includes. */
const PLAN_CATEGORIES: Record<string, readonly string[]> = {
  "individual-go": OPEN,
  "individual-go-v1": OPEN,
  "individual-goat": OPEN,
  "individual-pro": ALL,
  "individual-pro-v1": ALL,
  "individual-provider": ALL,
  "individual-max": ALL,
  "individual-ultra": ALL,
  "teams-pro": ALL,
};

const PLAN_NAMES: Record<string, string> = {
  "individual-go": "Go",
  "individual-go-v1": "Go",
  "individual-goat": "GOAT",
  "individual-pro": "Pro",
  "individual-pro-v1": "Pro",
  "individual-provider": "Provider",
  "individual-max": "Max",
  "individual-ultra": "Ultra",
  "teams-pro": "Teams Pro",
};

/** The monthly credit allowance of each plan, as Command Code's CLI (command-code 1.100.1) lists them. */
const PLAN_MONTHLY_CREDITS: Record<string, number> = {
  "individual-go": 10,
  "individual-go-v1": 10,
  "individual-goat": 70,
  "individual-pro": 30,
  "individual-pro-v1": 80,
  "individual-provider": 15,
  "individual-max": 150,
  "individual-ultra": 300,
  "teams-pro": 40,
};
const PLAN_KEYS_BY_LENGTH = Object.keys(PLAN_MONTHLY_CREDITS).sort((left, right) => right.length - left.length);

/** Subscription states in which the plan is in force. */
const ACTIVE = new Set(["active", "trialing", "past_due"]);

/** A plan's display name, such as "GOAT" for `individual-goat`. */
export function planName(planId: string): string {
  return (
    PLAN_NAMES[planId] ??
    planId
      .replace(/^individual-/u, "")
      .replace(/^teams?-/u, "Teams ")
      .split(/[\s_-]+/u)
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(" ")
  );
}

/** A plan's monthly credit allowance in USD, matched as Command Code's CLI matches plan IDs. */
export function planMonthlyCredits(planId: string | null | undefined): number | undefined {
  if (!planId) return undefined;
  const normalized = planId.toLowerCase().replace(/_/gu, "-");
  const key = PLAN_KEYS_BY_LENGTH.find((candidate) => normalized.startsWith(candidate));
  return key === undefined ? undefined : PLAN_MONTHLY_CREDITS[key];
}

/**
 * Whether a plan includes a model, as Command Code's CLI decides it: by the model's minimum plan
 * when both plans are known, else by the categories the plan includes. An unknown plan, or a
 * model without a known category, is not filtered.
 */
export function planIncludes(planId: string | null | undefined, model: Pick<CatalogModel, "minimumPlan" | "category">): boolean {
  if (!planId) return true;
  const categories = PLAN_CATEGORIES[planId];
  if (categories === undefined) return true;
  const category = model.category === "premium" || model.category === "opensource" ? model.category : undefined;
  if (category === undefined) return true;
  if (model.minimumPlan === null) return false;
  if (model.minimumPlan !== undefined) {
    const have = (PLAN_ORDER as readonly string[]).indexOf(planId);
    const need = (PLAN_ORDER as readonly string[]).indexOf(model.minimumPlan);
    if (have !== -1 && need !== -1) return have >= need;
  }
  return categories.includes(category);
}

/** The plan in force from `/alpha/billing/subscriptions`, or null when none is. */
export function activePlan(subscriptionBody: unknown): string | null {
  const body = subscriptionBody as { data?: { planId?: unknown; status?: unknown }; planId?: unknown; status?: unknown } | undefined;
  const data = body?.data && typeof body.data === "object" ? body.data : body;
  const planId = data?.planId;
  if (typeof planId !== "string" || planId === "") return null;
  return typeof data?.status === "string" && !ACTIVE.has(data.status) ? null : planId;
}

/** A reading of the plan the key's organization is on. */
export interface PlanReading {
  /** The plan in force, or null when the organization has none. */
  planId: string | null;
  observedAt: number;
}

interface PlanCache extends PlanReading {
  key: string;
}

/** Identifies a key in the cache without storing it. */

/** Remembers the plan a key was last read on. */
export async function rememberPlan(key: string, planId: string | null, observedAt = Date.now()): Promise<void> {
  await writeCache("commandcode-plan.json", { key: keyId(key), planId, observedAt } satisfies PlanCache).catch(() => undefined);
}

/** The plan last read with this key, however old. */
export async function cachedPlan(key: string): Promise<PlanReading | undefined> {
  const cache = (await readCache("commandcode-plan.json")) as PlanCache | undefined;
  if (!cache || cache.key !== keyId(key) || typeof cache.observedAt !== "number" || !(typeof cache.planId === "string" || cache.planId === null)) return undefined;
  return { planId: cache.planId, observedAt: cache.observedAt };
}

/** Reads the plan with the key from Command Code: the organization, then its subscription. */
export async function fetchPlan(key: string): Promise<PlanReading> {
  const headers = { authorization: `Bearer ${key}` };
  const whoami = (await fetchJson(`${API_ROOT}/alpha/whoami`, headers)) as { org?: { id?: unknown }; data?: { org?: { id?: unknown } } } | undefined;
  const orgId = whoami?.org?.id ?? whoami?.data?.org?.id;
  const query = typeof orgId === "string" && orgId !== "" ? `?orgId=${encodeURIComponent(orgId)}` : "";
  const planId = activePlan(await fetchJson(`${API_ROOT}/alpha/billing/subscriptions${query}`, headers));
  const observedAt = Date.now();
  await rememberPlan(key, planId, observedAt);
  return { planId, observedAt };
}

/**
 * The key's plan: the cached reading while it is fresh, else read again. A failed read falls back
 * to the cached reading, then to undefined (not filtered).
 */
export async function loadPlan(key: string, log: (message: string) => void, options: { waitForStale?: boolean } = {}): Promise<PlanReading | undefined> {
  const cached = await cachedPlan(key);
  if (cached && Date.now() - cached.observedAt < PLAN_FRESH_MS) return cached;
  const fresh = fetchPlan(key).catch((error: unknown) => {
    log(`Command Code's plan could not be read${cached ? "; using the last reading" : ""}: ${error instanceof Error ? error.message : String(error)}`);
    return cached;
  });
  // A stale reading serves at once while the new one is read, unless the caller waits for it.
  if (cached && !options.waitForStale) {
    void fresh;
    return cached;
  }
  return fresh;
}

/**
 * The models Paseo lists, in order: those the plan includes, narrowed to the chosen ones when the
 * user chose some, in the order chosen.
 */
export function listedModels<T extends Pick<CatalogModel, "id" | "minimumPlan" | "category">>(models: readonly T[], planId: string | null | undefined, chosen: readonly string[]): T[] {
  const included = models.filter((model) => planIncludes(planId, model));
  if (chosen.length === 0) return included;
  const byId = new Map(included.map((model) => [model.id, model]));
  const seen = new Set<string>();
  return chosen.flatMap((id) => {
    const model = byId.get(id);
    if (model === undefined || seen.has(id)) return [];
    seen.add(id);
    return [model];
  });
}
