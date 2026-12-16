import type { Context, Volatile } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/cordis-plugin-loader";
import { credentialRef } from "@deepseek-ai/dsh-credentials";
import { RetryPolicySchema, type RetryPolicyConfig } from "@deepseek-ai/dsh-llm";
import z from "@deepseek-ai/schemastery";
import type { Api, Model } from "@earendil-works/pi-ai";
import { listedModels } from "./commandcode-catalog.js";
import { registerPiRoute, scheduleRefreshes, THINKING_LEVELS } from "./pi-route.js";
import { installProviderProxies } from "./provider-proxy.js";
import { availableModels, KEY_REFS, loadSakuraCatalog, OPENAI_BASE, ROUTE, type SakuraCatalog, type SakuraModel } from "./sakura-catalog.js";

export { availableModels, KNOWN_MODELS, parseSakuraCatalog, type SakuraCatalog, type SakuraModel } from "./sakura-catalog.js";

/**
 * Sakura AI Engine's Foundation Model Free Plan as the `sakura-ai-engine` provider route (ADR 39).
 * One account token reaches the service's OpenAI-compatible Chat Completions endpoint. The models
 * that support tool calls are served from the manual's specifications, narrowed to what the key
 * may call when its model list is available, each with its reasoning levels through dsh's pi-ai
 * adapter.
 */

export const name = "llm-sakura-ai-engine";
export const inject = ["llm", "credentials"];

const DISPLAY_NAME = "Sakura AI Engine";
const CATALOG_REFRESH_MS = 60 * 60_000;

export interface Config {
  apiKeyEnv: Volatile<string>;
  /** The models Paseo lists, in order; empty lists every model Sakura AI Engine serves. */
  models: Volatile<string[]>;
  retryPolicy: Volatile<RetryPolicyConfig | undefined>;
}

export const Config = z.object({
  apiKeyEnv: z.string().role("credential-ref").default(KEY_REFS[0]!).volatile(),
  models: z.array(z.string()).volatile(),
  retryPolicy: RetryPolicySchema.volatile(),
});

/** pi-ai's thinking-level map for a Sakura model's reasoning controls. */
export function sakuraThinkingLevelMap(entry: SakuraModel): Record<string, string | null> {
  const map: Record<string, string | null> = {};
  if (!entry.reasoning) return map;
  for (const level of THINKING_LEVELS) {
    if (level === "off") map.off = entry.canDisableReasoning ? "none" : null;
    else if (level === "low" || level === "medium" || level === "high") map[level] = entry.efforts.includes(level) ? level : null;
    else map[level] = null;
  }
  return map;
}

/** The pi-ai model for one Sakura AI Engine model: Chat Completions with max_tokens and the model's reasoning. */
export function sakuraPiModel(entry: SakuraModel): Model<Api> {
  const reasoning = entry.reasoning;
  const supportsReasoningEffort = reasoning && entry.efforts.length > 0;
  return {
    id: entry.id,
    name: entry.name,
    provider: ROUTE,
    input: [...entry.input],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: entry.contextWindow,
    maxTokens: Math.min(entry.contextWindow, entry.maxOutputTokens),
    reasoning,
    ...(reasoning ? { thinkingLevelMap: sakuraThinkingLevelMap(entry) } : {}),
    api: "openai-completions",
    baseUrl: OPENAI_BASE,
    compat: {
      supportsStore: false,
      supportsDeveloperRole: false,
      supportsReasoningEffort,
      maxTokensField: "max_tokens",
      supportsStrictMode: false,
    },
  } as Model<Api>;
}

export async function apply(ctx: Context, config: Config): Promise<void> {
  const log = (message: string) => ctx.logger.warn(`llm-sakura-ai-engine: ${message}`);
  let catalog: SakuraCatalog | undefined;

  const storedKey = async (): Promise<string | undefined> => {
    const credentials = ctx.get("credentials");
    const named = config.apiKeyEnv.get();
    for (const ref of [named, ...KEY_REFS.filter((candidate) => candidate !== named)]) {
      const hit = (await credentials?.resolve(credentialRef(ref)).catch(() => undefined))?.value;
      if (hit) return hit;
    }
    return undefined;
  };
  // The key's list decides which preview models remain available; without one, the manual's list serves.
  const refresh = async () => {
    const key = await storedKey();
    catalog = key === undefined ? undefined : await loadSakuraCatalog(key, log);
  };
  const ready = (async () => {
    // Sakura AI Engine's proxy, if set, carries the model list read as well (ADR 26).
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
      key: JSON.stringify([catalog?.key ?? null, catalog?.ids ?? null]),
      models: availableModels(catalog).map(sakuraPiModel),
    }),
    listed: () => listedModels(availableModels(catalog), undefined, config.models.get() ?? []).map((model) => model.id),
    ready,
    onKeyChange: () => void refresh(),
  });
  if (!registered) return;
  scheduleRefreshes(ctx, ready, [{ everyMs: () => CATALOG_REFRESH_MS, run: () => void refresh() }]);
}
