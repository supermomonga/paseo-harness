import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Context, Volatile } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/cordis-plugin-loader";
import { credentialRef } from "@deepseek-ai/dsh-credentials";
import { assertUsableApiKey, LlmError, resolveRetryPolicy, RetryPolicySchema, type LlmConfigurableProvider, type RetryPolicyConfig } from "@deepseek-ai/dsh-llm";
import { PiAiAdapter, type ResolvedPiAiProviderProfile } from "@deepseek-ai/dsh-llm-pi-ai";
import z from "@deepseek-ai/schemastery";
import type { Api, Model, Provider } from "@earendil-works/pi-ai";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { createProvider } from "@earendil-works/pi-ai/models";

/**
 * Command Code's subscription plans (GOAT, Pro, Max, Team) as the `commandcode` provider route
 * (ADR 19). Models come from Command Code's own client catalog, which says per model which wire
 * it speaks, its input types, reasoning levels, output cap, and whether it supports zero data
 * retention; requests go through dsh's pi-ai adapter, so they behave like dsh's other routes.
 */

export const name = "llm-commandcode";
export const inject = ["llm"];

export const ROUTE = "commandcode";
const DISPLAY_NAME = "Command Code";
const API_ROOT = "https://api.commandcode.ai";
const OPENAI_BASE = `${API_ROOT}/provider/v1`;
const ANTHROPIC_BASE = `${API_ROOT}/provider`;
const KEY_REFS = ["COMMANDCODE_API_KEY", "COMMAND_CODE_API_KEY"];
const FETCH_TIMEOUT_MS = 8_000;
const DEFAULT_REFRESH_SECONDS = 900;
const DEFAULT_MAX_OUTPUT = 65_536;
const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

export interface Config {
  apiKeyEnv: Volatile<string>;
  /** Send `x-cmd-zdr: 1` to models that support zero data retention. */
  zdr: Volatile<boolean>;
  /** List only models that support zero data retention. */
  zdrOnly: Volatile<boolean>;
  retryPolicy: Volatile<RetryPolicyConfig | undefined>;
}

export const Config = z.object({
  apiKeyEnv: z.string().role("credential-ref").default(KEY_REFS[0]!).volatile(),
  zdr: z.boolean().default(true).volatile(),
  zdrOnly: z.boolean().default(false).volatile(),
  retryPolicy: RetryPolicySchema.volatile(),
});

// --- catalog ----------------------------------------------------------------------------------

/** One model of Command Code's client catalog, as this route uses it. */
export interface CatalogModel {
  id: string;
  name: string;
  contextWindow: number;
  maxOutputTokens?: number;
  input: Array<"text" | "image">;
  efforts: string[];
  zdr: boolean;
  hidden: boolean;
  endpoints?: string[];
  pricing?: { input: number; output: number; cacheRead: number; cacheWrite: number };
}

export interface Catalog {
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
      ...(endpoints.has(id) ? { endpoints: endpoints.get(id)! } : {}),
      ...(num(pricing.inputCost) !== undefined
        ? { pricing: { input: num(pricing.inputCost)!, output: num(pricing.outputCost) ?? 0, cacheRead: num(pricing.cacheReadCost) ?? 0, cacheWrite: num(pricing.cacheWriteCost) ?? 0 } }
        : {}),
    });
  }
  const refresh = num((client as Json).refreshAfterSeconds);
  return { fetchedAt: now, refreshAfterSeconds: refresh && refresh > 0 ? refresh : DEFAULT_REFRESH_SECONDS, models };
}

const cachePath = () => join(process.env.DSH_HOME || join(homedir(), ".dsh"), "cache", "paseo-harness", "commandcode-catalog.json");

async function readCache(): Promise<Catalog | undefined> {
  try {
    const cached = JSON.parse(await readFile(cachePath(), "utf8")) as Catalog;
    return Array.isArray(cached.models) && typeof cached.fetchedAt === "number" ? cached : undefined;
  } catch {
    return undefined;
  }
}

async function writeCache(catalog: Catalog): Promise<void> {
  const path = cachePath();
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(catalog), { mode: 0o600 });
  await rename(temporary, path);
}

async function fetchJson(url: string): Promise<unknown> {
  const response = await fetch(url, { headers: { accept: "application/json", "user-agent": "paseo-harness" }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response.json();
}

/** Command Code's catalog: fetched when the cached copy is due, else the cache. Never throws. */
async function loadCatalog(log: (message: string) => void): Promise<Catalog | undefined> {
  if (process.env.PASEO_HARNESS_COMMANDCODE_CATALOG === "off") return undefined;
  const cached = await readCache();
  if (cached && Date.now() - cached.fetchedAt < cached.refreshAfterSeconds * 1000) return cached;
  try {
    const [client, plain] = await Promise.all([fetchJson(`${OPENAI_BASE}/models?view=client`), fetchJson(`${OPENAI_BASE}/models`).catch(() => undefined)]);
    const catalog = parseCatalog(client, plain);
    await writeCache(catalog).catch(() => undefined);
    return catalog;
  } catch (error) {
    log(`Command Code's model catalog could not be fetched${cached ? "; using the cached copy" : ""}: ${error instanceof Error ? error.message : String(error)}`);
    return cached;
  }
}

// --- pi-ai models -----------------------------------------------------------------------------

/** pi-ai's thinking-level map for a model's levels, each sent under its own name. */
export function thinkingLevelMap(efforts: readonly string[]): Record<string, string | null> {
  const map: Record<string, string | null> = {};
  for (const level of THINKING_LEVELS) {
    // A listed "off" stays absent, which pi-ai reads as "supported, send nothing".
    if (efforts.includes(level)) {
      if (level !== "off") map[level] = level;
    } else map[level] = null;
  }
  return map;
}

/** The pi-ai model for one catalog entry: Claude over Anthropic Messages, the rest over Chat Completions. */
export function piModel(entry: CatalogModel, options: { zdr: boolean }): Model<Api> {
  const anthropic = entry.id.startsWith("claude-") || (entry.endpoints !== undefined && entry.endpoints.includes("/messages") && !entry.endpoints.includes("/chat/completions"));
  const reasoning = entry.efforts.some((level) => level !== "off");
  const base = {
    id: entry.id,
    name: entry.name,
    provider: ROUTE,
    input: [...entry.input],
    cost: entry.pricing ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: entry.contextWindow,
    maxTokens: Math.min(entry.contextWindow, entry.maxOutputTokens ?? DEFAULT_MAX_OUTPUT),
    reasoning,
    ...(reasoning ? { thinkingLevelMap: thinkingLevelMap(entry.efforts) } : {}),
    ...(options.zdr && entry.zdr ? { headers: { "x-cmd-zdr": "1" } } : {}),
  };
  if (anthropic)
    return {
      ...base,
      api: "anthropic-messages",
      baseUrl: ANTHROPIC_BASE,
      compat: { supportsEagerToolInputStreaming: false, supportsLongCacheRetention: false, supportsCacheControlOnTools: false, ...(reasoning ? { forceAdaptiveThinking: true } : {}) },
    } as Model<Api>;
  return {
    ...base,
    api: "openai-completions",
    baseUrl: OPENAI_BASE,
    compat: { supportsStore: false, supportsDeveloperRole: false, supportsReasoningEffort: reasoning, maxTokensField: "max_tokens" },
  } as Model<Api>;
}

/** The models this route lists: visible ones, and only ZDR-capable ones when asked. */
export function routeModels(catalog: Catalog | undefined, options: { zdr: boolean; zdrOnly: boolean }): Model<Api>[] {
  return (catalog?.models ?? []).filter((entry) => !entry.hidden && (!options.zdrOnly || entry.zdr)).map((entry) => piModel(entry, options));
}

function piProvider(models: Model<Api>[]): Provider {
  return createProvider({
    id: ROUTE,
    name: DISPLAY_NAME,
    baseUrl: OPENAI_BASE,
    // The adapter resolves the key through dsh's credentials and hands it to each request.
    auth: { apiKey: { name: DISPLAY_NAME, resolve: ({ credential }) => Promise.resolve({ auth: credential?.key === undefined ? {} : { apiKey: credential.key }, source: DISPLAY_NAME }) } },
    models,
    api: { "anthropic-messages": anthropicMessagesApi(), "openai-completions": openAICompletionsApi() },
  } as Parameters<typeof createProvider>[0]) as Provider;
}

// --- plugin -----------------------------------------------------------------------------------

export async function apply(ctx: Context, config: Config): Promise<void> {
  const settingsNs = ctx.fiber.entry?.options.id ?? name;
  const log = (message: string) => ctx.logger.warn(`llm-commandcode: ${message}`);
  let catalog = await loadCatalog(log);
  let memo: { key: string; profiles: ReadonlyMap<string, ResolvedPiAiProviderProfile> } | undefined;

  const profiles = (): ReadonlyMap<string, ResolvedPiAiProviderProfile> => {
    const options = { zdr: config.zdr.get(), zdrOnly: config.zdrOnly.get() };
    const apiKeyEnv = config.apiKeyEnv.get();
    const retryPolicy = config.retryPolicy.get();
    const key = JSON.stringify([catalog?.fetchedAt ?? 0, options, apiKeyEnv, retryPolicy ?? null]);
    if (memo?.key === key) return memo.profiles;
    const models = routeModels(catalog, options);
    const profile = {
      provider: ROUTE,
      displayName: DISPLAY_NAME,
      apiKeyEnv: credentialRef(apiKeyEnv),
      streamIdleTimeoutMs: 300_000,
      maxRequestImageBytes: 20_971_520,
      maxRequestImages: 50,
      imageOffloadCountQuantum: 20,
      requestImagePixelBudget: 4_194_304,
      requestImageMaxBytes: 1_048_576,
      retryPolicy: resolveRetryPolicy(retryPolicy as RetryPolicyConfig | undefined, "llm-commandcode: retryPolicy"),
      configuredMaxTokens: new Map(),
      modelErrors: new Map(),
      piProvider: piProvider(models),
      ...(catalog === undefined ? { catalogError: "Command Code's model catalog is not available yet" } : {}),
    } as unknown as ResolvedPiAiProviderProfile;
    memo = { key, profiles: new Map([[ROUTE, profile]]) };
    return memo.profiles;
  };

  const resolveApiKey = async (_provider: string, profile: ResolvedPiAiProviderProfile): Promise<string | undefined> => {
    const credentials = ctx.get("credentials");
    const refs = [String(profile.apiKeyEnv), ...KEY_REFS.filter((ref) => ref !== String(profile.apiKeyEnv))];
    for (const ref of refs) {
      const hit = (await credentials?.resolve(credentialRef(ref)))?.value;
      if (hit) return assertUsableApiKey(hit, "llm-commandcode", credentialRef(ref));
    }
    throw new LlmError(
      `llm-commandcode: no Command Code API key; store ${refs[0]} on the plugin's Models tab or export it`,
      "MISSING_CREDENTIAL",
    );
  };

  const adapter = new PiAiAdapter({
    profiles,
    resolveApiKey,
    auth: {
      credentials: { read: () => Promise.resolve(undefined), write: () => Promise.resolve(), delete: () => Promise.resolve() },
      authContext: { env: () => Promise.resolve(undefined), fileExists: () => Promise.resolve(false) },
    } as unknown as ConstructorParameters<typeof PiAiAdapter>[0]["auth"],
  });

  const directory: LlmConfigurableProvider = {
    provider: ROUTE,
    displayName: DISPLAY_NAME,
    settingsNs,
    settingsPath: [],
    declared: false,
    defaultBaseURL: OPENAI_BASE,
    nativeAuth: { env: [...KEY_REFS], oauth: false },
  };
  try {
    const registration = ctx.llm.registerAdapter([ROUTE], adapter);
    ctx.llm.registerConfigurableProviders([directory]);
    let retryFacts = JSON.stringify(config.retryPolicy.get() ?? null);
    ctx.on("loader/volatile-update", () => {
      const next = JSON.stringify(config.retryPolicy.get() ?? null);
      // The registry captures each route's retry policy at registration.
      if (next !== retryFacts) {
        registration.replace([ROUTE]);
        retryFacts = next;
      }
    });
  } catch (error) {
    ctx.logger.error(
      `llm-commandcode: the "${ROUTE}" route is already registered, for example by a hand-written llm-pi-ai provider; remove that provider to use the bundled one (${error instanceof Error ? error.message : String(error)})`,
    );
    return;
  }

  // A long-running session follows the catalog as Command Code updates it.
  const timer = setInterval(
    () =>
      void loadCatalog(log).then((next) => {
        if (next && next.fetchedAt !== catalog?.fetchedAt) catalog = next;
      }),
    (catalog?.refreshAfterSeconds ?? DEFAULT_REFRESH_SECONDS) * 1000,
  );
  timer.unref?.();
  ctx.effect(() => () => clearInterval(timer));
}
