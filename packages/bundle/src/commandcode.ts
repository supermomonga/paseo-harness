import type { Context, Volatile } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/cordis-plugin-loader";
import { credentialRef } from "@deepseek-ai/dsh-credentials";
import { RetryPolicySchema, type RetryPolicyConfig } from "@deepseek-ai/dsh-llm";
import z from "@deepseek-ai/schemastery";
import type { Api, Model } from "@earendil-works/pi-ai";
import { API_ROOT, KEY_REFS, listedModels, loadCatalog, loadPlan, OPENAI_BASE, type Catalog, type CatalogModel, type PlanReading } from "./commandcode-catalog.js";
import { registerPiRoute, scheduleRefreshes, THINKING_LEVELS } from "./pi-route.js";
import { installProviderProxies } from "./provider-proxy.js";

export { parseCatalog, type Catalog, type CatalogModel } from "./commandcode-catalog.js";

/**
 * Command Code's subscription plans (GOAT, Pro, Max, Team) as the `commandcode` provider route
 * (ADR 19). Models come from Command Code's own client catalog, which says per model which wire
 * it speaks, its input types, reasoning levels, output cap, and whether it supports zero data
 * retention; requests go through dsh's pi-ai adapter, so they behave like dsh's other routes.
 * Paseo lists the models the plan includes, or the ones the user chose (ADR 20).
 */

export const name = "llm-commandcode";
export const inject = ["llm", "credentials"];

export const ROUTE = "commandcode";
const DISPLAY_NAME = "Command Code";
const ANTHROPIC_BASE = `${API_ROOT}/provider`;
const DEFAULT_REFRESH_SECONDS = 900;
const PLAN_CHECK_MS = 5 * 60_000;
const DEFAULT_MAX_OUTPUT = 65_536;

export interface Config {
  apiKeyEnv: Volatile<string>;
  /** Send `x-cmd-zdr: 1` to models that support zero data retention. */
  zdr: Volatile<boolean>;
  /** Serve only models that support zero data retention. */
  zdrOnly: Volatile<boolean>;
  /** The models Paseo lists, in order; empty lists every model the plan includes. */
  models: Volatile<string[]>;
  retryPolicy: Volatile<RetryPolicyConfig | undefined>;
}

export const Config = z.object({
  apiKeyEnv: z.string().role("credential-ref").default(KEY_REFS[0]!).volatile(),
  zdr: z.boolean().default(true).volatile(),
  zdrOnly: z.boolean().default(false).volatile(),
  models: z.array(z.string()).volatile(),
  retryPolicy: RetryPolicySchema.volatile(),
});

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
      // Command Code requires a session id per conversation on /v1/messages too; pi-ai's
      // affinity header is one of the headers it accepts as the fallback (Provider API docs).
      compat: { supportsEagerToolInputStreaming: false, supportsLongCacheRetention: false, supportsCacheControlOnTools: false, sendSessionAffinityHeaders: true, ...(reasoning ? { forceAdaptiveThinking: true } : {}) },
    } as Model<Api>;
  return {
    ...base,
    api: "openai-completions",
    baseUrl: OPENAI_BASE,
    // Command Code requires a session id per conversation and reads the body's prompt_cache_key,
    // which pi-ai sends with this mode (the "auto" default never fires for this base URL).
    compat: { supportsStore: false, supportsDeveloperRole: false, supportsReasoningEffort: reasoning, maxTokensField: "max_tokens", promptCacheKeyMode: "enabled" },
  } as Model<Api>;
}

/** The catalog models this route serves: visible ones, and only ZDR-capable ones when asked. */
export function servedModels(catalog: Catalog | undefined, options: { zdrOnly: boolean }): CatalogModel[] {
  return (catalog?.models ?? []).filter((entry) => !entry.hidden && (!options.zdrOnly || entry.zdr));
}

/** The pi-ai models this route serves. */
export function routeModels(catalog: Catalog | undefined, options: { zdr: boolean; zdrOnly: boolean }): Model<Api>[] {
  return servedModels(catalog, options).map((entry) => piModel(entry, options));
}

// --- plugin -----------------------------------------------------------------------------------

export async function apply(ctx: Context, config: Config): Promise<void> {
  const log = (message: string) => ctx.logger.warn(`llm-commandcode: ${message}`);
  let catalog: Catalog | undefined;
  let plan: PlanReading | undefined;

  const storedKey = async (): Promise<string | undefined> => {
    const credentials = ctx.get("credentials");
    const named = config.apiKeyEnv.get();
    for (const ref of [named, ...KEY_REFS.filter((candidate) => candidate !== named)]) {
      const hit = (await credentials?.resolve(credentialRef(ref)).catch(() => undefined))?.value;
      if (hit) return hit;
    }
    return undefined;
  };
  // The plan decides which models Paseo lists; an unknown plan lists them all.
  const refreshPlan = async () => {
    const key = await storedKey();
    plan = key === undefined ? undefined : await loadPlan(key, log);
  };
  // Registering waits for neither, so the route is there as soon as dsh is ready.
  const ready = (async () => {
    // Command Code's proxy, if set, carries the catalog and plan reads as well (ADR 26).
    await installProviderProxies(ctx, log);
    catalog = await loadCatalog(log);
    await refreshPlan();
  })().catch((error: unknown) => log(`reading the catalog or the plan failed: ${error instanceof Error ? error.message : String(error)}`));

  const registered = registerPiRoute(ctx, {
    plugin: name,
    route: ROUTE,
    displayName: DISPLAY_NAME,
    defaultBaseURL: OPENAI_BASE,
    keyRefs: KEY_REFS,
    apiKeyEnv: () => config.apiKeyEnv.get(),
    retryPolicy: () => config.retryPolicy.get() as RetryPolicyConfig | undefined,
    models: () => {
      const options = { zdr: config.zdr.get(), zdrOnly: config.zdrOnly.get() };
      return {
        key: JSON.stringify([catalog?.fetchedAt ?? 0, options]),
        models: routeModels(catalog, options),
        ...(catalog === undefined ? { catalogError: "Command Code's model catalog is not available yet" } : {}),
      };
    },
    listed: () => listedModels(servedModels(catalog, { zdrOnly: config.zdrOnly.get() }), plan?.planId, config.models.get() ?? []).map((model) => model.id),
    ready,
    onKeyChange: () => void refreshPlan(),
  });
  if (!registered) return;

  // A long-running session follows the catalog as Command Code updates it, and the plan.
  scheduleRefreshes(ctx, ready, [
    {
      everyMs: () => (catalog?.refreshAfterSeconds ?? DEFAULT_REFRESH_SECONDS) * 1000,
      run: () =>
        void loadCatalog(log).then((next) => {
          if (next && next.fetchedAt !== catalog?.fetchedAt) catalog = next;
        }),
    },
    { everyMs: () => PLAN_CHECK_MS, run: () => void refreshPlan() },
  ]);
}
