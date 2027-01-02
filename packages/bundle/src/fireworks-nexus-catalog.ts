import { keyId, readCache, writeCache } from "./harness-cache.js";
import type { Api, Model } from "@earendil-works/pi-ai";
import { FIREWORKS_MODELS } from "@earendil-works/pi-ai/providers/fireworks.models";
import { proxyRouteHeaders } from "./provider-proxy.js";

/**
 * Fireworks Nexus's models and plan for the `fireworks-nexus` route (ADR 54). Nexus accounts and
 * keys are separate from Fireworks platform accounts, though requests use the same
 * `api.fireworks.ai` endpoints. The key's plan decides whether the route serves only Nexus Auto
 * (`auto`) or also the coding models the serverless catalog lists. Both readings are cached in the
 * Harness Home.
 */

export const ROUTE = "fireworks-nexus";
export const GATEWAY = "https://api.fireworks.ai";
export const INFERENCE_BASE = `${GATEWAY}/inference`;
export const OPENAI_BASE = `${INFERENCE_BASE}/v1`;
export const KEY_REFS = ["FIREWORKS_NEXUS_API_KEY"];
export const AUTO_ID = "auto";
const USER_AGENT = "paseo-harness";
const FETCH_TIMEOUT_MS = 15_000;
/** The catalog and plan can change with the account and Fireworks' releases. */
const CATALOG_FRESH_MS = 15 * 60_000;
const FORMAT = 2;

type Json = Record<string, unknown>;
const num = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
const str = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item !== "") : []);
const shortId = (resource: string): string => resource.split("/").at(-1) ?? resource;
const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

const PI_MODELS = FIREWORKS_MODELS as unknown as Record<string, Model<Api>>;

/** The installed pi-ai catalog's Fireworks model for a short gateway slug, when it has one. */
export function fireworksPiModel(id: string): Model<Api> | undefined {
  return PI_MODELS[`accounts/fireworks/models/${id}`] ?? PI_MODELS[`accounts/fireworks/routers/${id}`];
}

/**
 * The installed pi-ai catalog's Fireworks model for the closest known family of a new model ID:
 * `deepseek-v4p1-flash-1214` finds `deepseek-v4p1-flash`, so a version refresh keeps its family's
 * reasoning levels until pi-ai lists it.
 */
export function fireworksPiFamilyModel(id: string): Model<Api> | undefined {
  const parts = id.split("-");
  for (let end = parts.length - 1; end > 0; end--) {
    const known = fireworksPiModel(parts.slice(0, end).join("-"));
    if (known !== undefined) return known;
  }
  return undefined;
}

/** One Fireworks Nexus model, as paseo-harness serves it. */
export interface FireworksNexusModel {
  id: string;
  name: string;
  contextWindow: number;
  maxTokens: number;
  input: Array<"text" | "image">;
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
  reasoning: boolean;
  /** Reasoning efforts used when neither pi-ai's catalog nor a known family describes this model. */
  efforts: string[];
  /** Nexus Auto, which picks a model for each turn rather than naming one. */
  auto?: boolean;
  /** A Flex router, listed only when the plan lets the account choose models. */
  flex?: boolean;
  created?: number;
}

/** The Nexus Auto entry: it honors every effort through max and takes text and images. */
export const AUTO_MODEL: FireworksNexusModel = {
  id: AUTO_ID,
  name: "Nexus Auto",
  contextWindow: 1_048_575,
  maxTokens: 131_072,
  input: ["text", "image"],
  cost: ZERO_COST,
  reasoning: true,
  efforts: ["low", "medium", "high", "xhigh", "max"],
  auto: true,
};

/** The account's Nexus plan, as the gateway reports it. */
export interface FireworksNexusPlan {
  /** The plan in force for billing, such as PRO, TEAMS, or ENTERPRISE. */
  tier: string;
  state: string;
  /** The plan whose model access applies, such as PRO or TEAMS. */
  catalogTier: string;
  /** Whether the account may choose a specific open model instead of auto. */
  allowModelChoice: boolean;
}

export interface FireworksNexusCatalog {
  format: number;
  /** Which key the catalog was read with, hashed. */
  key: string;
  fetchedAt: number;
  plan?: FireworksNexusPlan;
  models: FireworksNexusModel[];
}

const IN_FORCE_STATES = new Set(["ACTIVE", "CANCELING"]);
const AUTO_ONLY_TIERS = new Set(["PRO", "TEAMS"]);

/**
 * Reads the account's plans. The plan whose model access applies is the newest one not ended
 * (else the newest ended one); `allowModelChoice` counts only while that plan is in force.
 */
export function parseNexusPlans(body: unknown): FireworksNexusPlan {
  const raw = (body as { nexusPlans?: unknown } | null)?.nexusPlans;
  if (!Array.isArray(raw)) throw new Error("Fireworks Nexus's plan answer has no nexusPlans array");
  const plans = raw.filter((plan): plan is Json => plan !== null && typeof plan === "object" && !Array.isArray(plan));
  const current = plans.find((plan) => plan.state !== "ENDED") ?? plans[0];
  const inForce = plans.find((plan) => IN_FORCE_STATES.has(String(plan.state)) && typeof plan.state === "string") ?? plans.find((plan) => plan.state !== "ENDED") ?? plans[0];
  const tier = str(inForce?.tier) ?? "";
  const state = str(inForce?.state) ?? "";
  const catalogTier = str(current?.tier) ?? "";
  return {
    tier,
    state,
    catalogTier,
    allowModelChoice: IN_FORCE_STATES.has(String(current?.state)) && current?.allowModelChoice === true,
  };
}

/**
 * Whether the plan limits the model picker to Nexus Auto. An unread plan serves only Auto rather
 * than offering open models the account might not have; an account without a plan reads as not
 * limited, as Nexus CLI treats it.
 */
export function planLimitsToAuto(plan: FireworksNexusPlan | undefined): boolean {
  if (plan === undefined) return true;
  if (plan.allowModelChoice) return false;
  return AUTO_ONLY_TIERS.has(plan.catalogTier);
}

function pricingOf(pricing: unknown): FireworksNexusModel["cost"] | undefined {
  if (!Array.isArray(pricing)) return undefined;
  let input: number | undefined;
  let cacheRead: number | undefined;
  let output: number | undefined;
  for (const raw of pricing) {
    if (raw === null || typeof raw !== "object") continue;
    const item = raw as Json;
    const sku = typeof item.sku === "string" ? item.sku.toLowerCase() : "";
    const amount = Number(item.amount);
    if (!Number.isFinite(amount)) continue;
    if (sku.includes("input")) {
      if (sku.includes("uncached")) input ??= amount;
      else if (sku.includes("cached")) cacheRead ??= amount;
      else input ??= amount;
    } else if (sku.includes("output")) output ??= amount;
  }
  if (input === undefined && output === undefined) return undefined;
  return { input: input ?? 0, output: output ?? 0, cacheRead: cacheRead ?? 0, cacheWrite: 0 };
}

const FAMILY_NAMES: Record<string, string> = {
  deepseek: "DeepSeek",
  glm: "GLM",
  kimi: "Kimi",
  minimax: "MiniMax",
  ember: "Ember",
  muse: "Muse",
  inkling: "Inkling",
  nemotron: "Nemotron",
  qwen: "Qwen",
  hy: "Hy",
};

/** A display slug, such as `deepseek-flash` -> "DeepSeek Flash" or `glm-5p3` -> "GLM 5.3". */
function prettyName(id: string): string {
  return id
    .split(/[-_]/)
    .filter(Boolean)
    .map((token) => {
      const family = FAMILY_NAMES[token.toLowerCase()];
      if (family) return family;
      let match = token.match(/^([a-zA-Z])(\d+)p(\d+)$/u);
      if (match) return `${match[1]!.toUpperCase()}${match[2]}.${match[3]}`;
      match = token.match(/^(\d+)p(\d+)$/u);
      if (match) return `${match[1]}.${match[2]}`;
      if (/^v\d+$/iu.test(token)) return `V${token.slice(1)}`;
      if (/^[a-z]+$/iu.test(token)) return token.length <= 3 ? token.toUpperCase() : token.charAt(0).toUpperCase() + token.slice(1).toLowerCase();
      return token.charAt(0).toUpperCase() + token.slice(1);
    })
    .join(" ");
}

function routerName(routerId: string, baseName: string, mode: string, geo: string): string {
  if (routerId.endsWith("-latest")) return `${prettyName(routerId.slice(0, -"-latest".length))} Latest`;
  const suffix =
    mode === "ultrafast"
      ? " Ultra-fast"
      : mode === "fast"
        ? " Fast"
        : mode === "flex"
          ? " Flex"
          : mode === "flex-spot"
            ? " Flex Spot"
            : mode === "spot"
              ? " Spot"
              : mode === "priority"
                ? " Priority"
                : "";
  const region = geo === "us" || routerId.endsWith("-us") ? " (US)" : "";
  return `${baseName}${suffix}${region}`;
}

const ROUTER_ONLY_MODES = new Set(["fast", "ultrafast", "flex", "flex-spot"]);

type Row = Json;

/** A row's model ID, when it names a serverless model rather than a router resource. */
function rowModelId(row: Row): string {
  const resource = str(row.id) ?? "";
  if (!resource.includes("/models/")) return "";
  return shortId(resource);
}

/** A row's `use_cases` tags, or null when the row carries no tag list. */
function useCasesOf(row: Row): string[] | null {
  const raw = row.use_cases ?? row.useCases;
  return Array.isArray(raw) ? raw.filter((entry): entry is string => typeof entry === "string") : null;
}

function hasCodingUseCase(row: Row): boolean {
  return useCasesOf(row)?.some((entry) => entry.trim().toLowerCase() === "coding") ?? false;
}

/** A row's serving mode, inferred from its router slug when the row omits `serverless_mode`. */
function rowTier(row: Row): string {
  const mode = str(row.serverless_mode) ?? str(row.serverlessMode) ?? "";
  if (mode !== "") return mode;
  const usage = str(row.usage_identifier) ?? str(row.usageIdentifier) ?? "";
  if (usage.endsWith("-flex-spot")) return "flex-spot";
  return usage.endsWith("-flex") ? "flex" : "";
}

/**
 * Selects the coding rows from the full serverless catalog, as Nexus CLI does. Rows tagged
 * `coding` are kept, and a model's Flex and untagged Ultra-fast rows follow its coding tag. Flex
 * Spot is never offered. A catalog without any tags falls back to every row except Flex Spot.
 */
export function selectNexusCodingRows(rows: readonly unknown[]): Row[] {
  const objects = rows.filter((raw): raw is Row => raw !== null && typeof raw === "object" && !Array.isArray(raw));
  const hasTags = objects.some((row) => useCasesOf(row) !== null);
  const codingBaseModelIds = new Set<string>();
  for (const row of objects) {
    if (!hasCodingUseCase(row)) continue;
    const modelId = rowModelId(row);
    if (modelId !== "") codingBaseModelIds.add(modelId);
  }
  return objects.filter((row) => {
    if (String(row.kind ?? "").toLowerCase() === "router") return true;
    const modelId = rowModelId(row);
    if (modelId === "") return false;
    const tier = rowTier(row);
    if (tier === "flex-spot") return false;
    if (!hasTags) return true;
    if (tier === "flex") return codingBaseModelIds.has(modelId);
    if (hasCodingUseCase(row)) return true;
    return tier === "ultrafast" && (useCasesOf(row)?.length ?? 0) === 0 && codingBaseModelIds.has(modelId);
  });
}

/**
 * Reads the serverless coding catalog from the full serverless model list, selecting its rows
 * locally. Each row is one (model, serverless mode) pair; aliases and `usage_identifier` name the
 * stable and tier routers, and each becomes a model of its own. Nexus Auto is not part of the
 * catalog: the route always serves the static `auto` entry.
 */
export function parseNexusCatalog(body: unknown, key: string, now = Date.now()): FireworksNexusCatalog {
  const data = (body as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) throw new Error("Fireworks Nexus's model list has no data array");

  interface ModelFacts {
    name?: string;
    contextWindow?: number;
    input?: Array<"text" | "image">;
    pricing?: FireworksNexusModel["cost"];
    created?: number;
    standard: boolean;
  }
  interface RouterFacts {
    modelId: string;
    mode: string;
    geo: string;
    contextWindow?: number;
    input?: Array<"text" | "image">;
    pricing?: FireworksNexusModel["cost"];
    created?: number;
  }

  const modelFacts = new Map<string, ModelFacts>();
  const routerFacts = new Map<string, RouterFacts>();
  for (const row of selectNexusCodingRows(data)) {
    // Nexus Auto is served from its own static entry, not the router row.
    if (String(row.kind ?? "").toLowerCase() === "router") continue;
    const modelId = rowModelId(row);
    if (modelId === "") continue;
    const mode = rowTier(row);
    const geo = str(row.inference_geo) ?? "";
    const contextWindow = num(row.context_length);
    const inputs = strings(row.input_modalities);
    const input: Array<"text" | "image"> = inputs.includes("image") ? ["text", "image"] : ["text"];
    const pricing = pricingOf(row.pricing);
    const created = num(row.created);
    const facts = modelFacts.get(modelId) ?? { standard: false };
    if (facts.name === undefined) facts.name = str(row.display_name) ?? str(row.name);
    if (facts.contextWindow === undefined && contextWindow !== undefined && contextWindow > 0) facts.contextWindow = contextWindow;
    if (facts.input === undefined) facts.input = input;
    if (facts.created === undefined) facts.created = created;
    if (mode !== "priority" && pricing !== undefined && (mode === "standard" || facts.pricing === undefined)) facts.pricing = pricing;
    if (!ROUTER_ONLY_MODES.has(mode) && geo !== "us") facts.standard = true;
    modelFacts.set(modelId, facts);

    const routerIds: string[] = [];
    const usage = str(row.usage_identifier);
    if (usage?.includes("/routers/")) routerIds.push(shortId(usage));
    for (const alias of strings(row.aliases)) if (alias.includes("/routers/")) routerIds.push(shortId(alias));
    for (const routerId of routerIds) {
      if (routerId === "" || routerFacts.has(routerId)) continue;
      routerFacts.set(routerId, {
        modelId,
        mode,
        geo,
        ...(contextWindow !== undefined && contextWindow > 0 ? { contextWindow } : {}),
        input,
        ...(pricing !== undefined ? { pricing } : {}),
        ...(created !== undefined ? { created } : {}),
      });
    }
  }

  const models = new Map<string, FireworksNexusModel>();
  for (const [modelId, facts] of modelFacts) {
    if (!facts.standard || facts.contextWindow === undefined) continue;
    const known = fireworksPiModel(modelId);
    models.set(modelId, {
      id: modelId,
      name: facts.name ?? known?.name ?? prettyName(modelId),
      contextWindow: facts.contextWindow,
      maxTokens: Math.min(facts.contextWindow, 131_072),
      input: facts.input ?? ["text"],
      cost: facts.pricing ?? ZERO_COST,
      reasoning: true,
      efforts: ["low", "medium", "high"],
      ...(facts.created !== undefined ? { created: facts.created } : {}),
    });
  }
  for (const [routerId, facts] of routerFacts) {
    const base = models.get(facts.modelId);
    const contextWindow = facts.contextWindow ?? base?.contextWindow;
    if (contextWindow === undefined || contextWindow <= 0) continue;
    const known = fireworksPiModel(routerId);
    const name = known?.name ?? routerName(routerId, base?.name ?? prettyName(facts.modelId), facts.mode, facts.geo);
    models.set(routerId, {
      id: routerId,
      name,
      contextWindow,
      maxTokens: Math.min(contextWindow, 131_072),
      input: facts.input ?? base?.input ?? ["text"],
      cost: facts.pricing ?? base?.cost ?? ZERO_COST,
      reasoning: true,
      efforts: ["low", "medium", "high"],
      ...(facts.mode === "flex" ? { flex: true } : {}),
      ...((facts.created ?? base?.created) !== undefined ? { created: (facts.created ?? base?.created)! } : {}),
    });
  }

  const rank = (model: FireworksNexusModel): number => {
    if (model.id.endsWith("-latest") && !model.id.endsWith("-fast-latest")) return 0;
    if (model.id.endsWith("-fast-latest") || model.id.includes("ultrafast")) return 1;
    if (model.id.endsWith("-us")) return 2;
    return 3;
  };
  const ordered = [...models.values()].sort((left, right) => {
    const byRank = rank(left) - rank(right);
    if (byRank !== 0) return byRank;
    if (rank(left) === 3) {
      const byNewest = (right.created ?? 0) - (left.created ?? 0);
      if (byNewest !== 0) return byNewest;
    }
    return left.id.localeCompare(right.id);
  });
  return { format: FORMAT, key: keyId(key), fetchedAt: now, models: ordered };
}

/** The models the route serves: Nexus Auto always, and Fireworks' open models when the plan allows choosing them. */
export function availableModels(catalog: FireworksNexusCatalog | undefined): readonly FireworksNexusModel[] {
  if (catalog === undefined || planLimitsToAuto(catalog.plan)) return [AUTO_MODEL];
  const allowFlex = catalog.plan?.allowModelChoice === true;
  const models = allowFlex ? catalog.models : catalog.models.filter((model) => model.flex !== true);
  return [AUTO_MODEL, ...models];
}

async function fetchNexus(url: string, key: string): Promise<Response> {
  return fetch(url, {
    headers: {
      accept: "application/json",
      "user-agent": USER_AGENT,
      authorization: `Bearer ${key}`,
      // Fireworks Nexus's proxy, if the user set one, carries these requests too (ADR 26).
      ...proxyRouteHeaders(ROUTE),
    },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
}

async function fetchPlan(key: string): Promise<FireworksNexusPlan> {
  const verify = await fetchNexus(`${GATEWAY}/verifyApiKey`, key);
  if (!verify.ok) throw Object.assign(new Error(`the key check answered ${verify.status}`), { status: verify.status });
  const account = (verify.headers.get("x-fireworks-account-id") ?? "").trim().replace(/^accounts\//u, "");
  if (account === "") throw new Error("the key check answered without an account id");
  const response = await fetchNexus(`${GATEWAY}/v1/accounts/${encodeURIComponent(account)}/nexusPlans?pageSize=10`, key);
  if (!response.ok) throw Object.assign(new Error(`the plan request answered ${response.status}`), { status: response.status });
  return parseNexusPlans(await response.json());
}

async function fetchCatalogRows(key: string): Promise<unknown[]> {
  const rows: unknown[] = [];
  let pageToken = "";
  for (let page = 0; page < 20; page++) {
    const query = pageToken === "" ? "" : `?${new URLSearchParams({ pageToken }).toString()}`;
    const response = await fetchNexus(`${GATEWAY}/v1/serverless/models${query}`, key);
    if (!response.ok) throw Object.assign(new Error(`the model list answered ${response.status}`), { status: response.status });
    const body = (await response.json()) as { data?: unknown; nextPageToken?: unknown; next_page_token?: unknown };
    if (!Array.isArray(body.data)) throw new Error("the model list has no data array");
    rows.push(...body.data);
    const next = str(body.nextPageToken) ?? str(body.next_page_token) ?? "";
    if (next === "" || next === pageToken) break;
    pageToken = next;
  }
  return rows;
}

/**
 * The account's coding catalog and plan: the cached copy while fresh, else read again. A failed
 * read keeps the cached copy for the same key; never throws.
 */
export async function loadFireworksNexusCatalog(
  key: string,
  log: (message: string) => void,
  options: { fresh?: boolean; now?: number } = {},
): Promise<FireworksNexusCatalog | undefined> {
  if (process.env.PASEO_HARNESS_FIREWORKS_NEXUS_CATALOG === "off") return undefined;
  const stored = (await readCache("fireworks-nexus-catalog.json")) as FireworksNexusCatalog | undefined;
  const cached =
    stored?.format === FORMAT && stored.key === keyId(key) && Array.isArray(stored.models) && typeof stored.fetchedAt === "number" ? stored : undefined;
  const now = options.now ?? Date.now();
  if (cached && !options.fresh && now - cached.fetchedAt < CATALOG_FRESH_MS) return cached;

  const [planResult, rowsResult] = await Promise.allSettled([fetchPlan(key), fetchCatalogRows(key)]);
  const plan = planResult.status === "fulfilled" ? planResult.value : undefined;
  const rows = rowsResult.status === "fulfilled" ? rowsResult.value : undefined;
  if (planResult.status === "rejected")
    log(`Fireworks Nexus's plan could not be read${cached?.plan ? "; keeping the cached plan" : ""}: ${planResult.reason instanceof Error ? planResult.reason.message : String(planResult.reason)}`);
  if (rowsResult.status === "rejected")
    log(`Fireworks Nexus's model list could not be read${cached ? "; using the cached copy" : ""}: ${rowsResult.reason instanceof Error ? rowsResult.reason.message : String(rowsResult.reason)}`);
  if (rows === undefined && cached === undefined) return undefined;

  const resolvedPlan = plan ?? cached?.plan;
  const models = rows === undefined ? (cached?.models ?? []) : parseNexusCatalog({ data: rows }, key, now).models;
  const next: FireworksNexusCatalog = {
    format: FORMAT,
    key: keyId(key),
    fetchedAt: now,
    ...(resolvedPlan === undefined ? {} : { plan: resolvedPlan }),
    models,
  };
  await writeCache("fireworks-nexus-catalog.json", next).catch(() => undefined);
  return next;
}
