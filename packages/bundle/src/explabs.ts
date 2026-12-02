import type { Context, Volatile } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/cordis-plugin-loader";
import { credentialRef } from "@deepseek-ai/dsh-credentials";
import { RetryPolicySchema, type RetryPolicyConfig } from "@deepseek-ai/dsh-llm";
import z from "@deepseek-ai/schemastery";
import type { Api, Model } from "@earendil-works/pi-ai";
import { listedModels } from "./commandcode-catalog.js";
import { KEY_REFS, loadExplabsCatalog, OPENAI_BASE, ORIGIN, ROUTE, type ExplabsCatalog, type ExplabsModel } from "./explabs-catalog.js";
import { registerPiRoute, scheduleRefreshes, THINKING_LEVELS } from "./pi-route.js";
import { installProviderProxies } from "./provider-proxy.js";

export { parseKeyCatalog, parsePublicCatalog, type ExplabsCatalog, type ExplabsModel } from "./explabs-catalog.js";

/**
 * Experiential Labs as the `explabs` provider route (ADR 27): one key reaches many vendors' models
 * through Experiential Labs' gateway. Models come from what the key may call; Claude models speak
 * Anthropic Messages at the gateway's origin and the rest Chat Completions at `/v1`, through
 * dsh's pi-ai adapter.
 */

export const name = "llm-explabs";
export const inject = ["llm", "credentials"];

const DISPLAY_NAME = "Experiential Labs";
const DEFAULT_MAX_OUTPUT = 65_536;
const REFRESH_MS = 15 * 60_000;

export interface Config {
  apiKeyEnv: Volatile<string>;
  /** The models Paseo lists, in order; empty lists every model the key may call. */
  models: Volatile<string[]>;
  retryPolicy: Volatile<RetryPolicyConfig | undefined>;
}

export const Config = z.object({
  apiKeyEnv: z.string().role("credential-ref").default(KEY_REFS[0]!).volatile(),
  models: z.array(z.string()).volatile(),
  retryPolicy: RetryPolicySchema.volatile(),
});

/** pi-ai's thinking-level map for Experiential Labs' levels; its "none" turns reasoning off. */
export function explabsThinkingLevelMap(efforts: readonly string[]): Record<string, string | null> {
  const map: Record<string, string | null> = {};
  for (const level of THINKING_LEVELS) {
    const wire = level === "off" ? "none" : level;
    map[level] = efforts.includes(wire) ? wire : null;
  }
  return map;
}

/** The pi-ai model for one of the key's models: Claude over Anthropic Messages, the rest over Chat Completions. */
export function explabsPiModel(entry: ExplabsModel): Model<Api> {
  const anthropic = /^(anthropic\/)?claude-/u.test(entry.id);
  const levels = entry.efforts.filter((level) => level !== "none");
  const reasoning = entry.reasoning && levels.length > 0;
  const base = {
    id: entry.id,
    name: entry.name,
    provider: ROUTE,
    input: [...entry.input],
    cost: entry.pricing ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: entry.contextWindow,
    maxTokens: Math.min(entry.contextWindow, entry.maxOutputTokens ?? DEFAULT_MAX_OUTPUT),
    reasoning,
    ...(reasoning ? { thinkingLevelMap: explabsThinkingLevelMap(entry.efforts) } : {}),
  };
  if (anthropic)
    return {
      ...base,
      api: "anthropic-messages",
      baseUrl: ORIGIN,
      compat: { supportsEagerToolInputStreaming: false, supportsLongCacheRetention: false, supportsCacheControlOnTools: false, ...(reasoning ? { forceAdaptiveThinking: true } : {}) },
    } as Model<Api>;
  return {
    ...base,
    api: "openai-completions",
    baseUrl: OPENAI_BASE,
    compat: { supportsStore: false, supportsDeveloperRole: false, supportsReasoningEffort: reasoning, maxTokensField: "max_tokens" },
  } as Model<Api>;
}

export async function apply(ctx: Context, config: Config): Promise<void> {
  const log = (message: string) => ctx.logger.warn(`llm-explabs: ${message}`);
  let catalog: ExplabsCatalog | undefined;

  const storedKey = async (): Promise<string | undefined> => {
    const credentials = ctx.get("credentials");
    const named = config.apiKeyEnv.get();
    for (const ref of [named, ...KEY_REFS.filter((candidate) => candidate !== named)]) {
      const hit = (await credentials?.resolve(credentialRef(ref)).catch(() => undefined))?.value;
      if (hit) return hit;
    }
    return undefined;
  };
  // The key decides which models exist: the gateway lists only those the key may call.
  const refresh = async () => {
    const key = await storedKey();
    const next = key === undefined ? undefined : await loadExplabsCatalog(key, log);
    if (next !== undefined || key === undefined) catalog = next;
  };
  const ready = (async () => {
    // Experiential Labs' proxy, if set, carries the catalog reads as well (ADR 26).
    await installProviderProxies(ctx, log);
    await refresh();
  })().catch((error: unknown) => log(`reading the model list failed: ${error instanceof Error ? error.message : String(error)}`));

  const registered = registerPiRoute(ctx, {
    plugin: name,
    route: ROUTE,
    displayName: DISPLAY_NAME,
    defaultBaseURL: OPENAI_BASE,
    keyRefs: KEY_REFS,
    apiKeyEnv: () => config.apiKeyEnv.get(),
    retryPolicy: () => config.retryPolicy.get() as RetryPolicyConfig | undefined,
    models: () => ({
      key: JSON.stringify([catalog?.key ?? null, catalog?.fetchedAt ?? 0]),
      models: (catalog?.models ?? []).map(explabsPiModel),
      ...(catalog === undefined ? { catalogError: "Experiential Labs' model list is not available; store EXPLABS_API_KEY on the Models tab" } : {}),
    }),
    listed: () => listedModels(catalog?.models ?? [], undefined, config.models.get() ?? []).map((model) => model.id),
    ready,
    onKeyChange: () => void refresh(),
  });
  if (!registered) return;
  scheduleRefreshes(ctx, ready, [{ everyMs: () => REFRESH_MS, run: () => void refresh() }]);
}
