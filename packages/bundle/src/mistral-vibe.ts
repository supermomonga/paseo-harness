import type { Context, Volatile } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/cordis-plugin-loader";
import { credentialRef } from "@deepseek-ai/dsh-credentials";
import { RetryPolicySchema, type RetryPolicyConfig } from "@deepseek-ai/dsh-llm";
import z from "@deepseek-ai/schemastery";
import type { Api, Model } from "@earendil-works/pi-ai";
import { listedModels } from "./commandcode-catalog.js";
import {
  availableModels,
  KEY_REFS,
  loadMistralVibeCatalog,
  ORIGIN,
  ROUTE,
  VIBE_HEADERS,
  type MistralVibeCatalog,
  type MistralVibeModel,
} from "./mistral-vibe-catalog.js";
import { registerPiRoute, scheduleRefreshes, THINKING_LEVELS } from "./pi-route.js";
import { installProviderProxies } from "./provider-proxy.js";

export { availableModels, KNOWN_MODELS, parseMistralVibeCatalog, type MistralVibeCatalog, type MistralVibeModel } from "./mistral-vibe-catalog.js";

/**
 * Mistral Vibe's Vibe Code surface as the `mistral-vibe` route (ADR 41). Requests carry the Vibe
 * metadata header, so Mistral bills them to the plan's Vibe monthly budget, and the route serves
 * the models in the Vibe Code catalog through dsh's pi-ai adapter. The built-in `mistral` route
 * stays for requests billed to the API monthly budget.
 */

export const name = "llm-mistral-vibe";
export const inject = ["llm", "credentials"];

const DISPLAY_NAME = "Mistral Vibe";
const CATALOG_REFRESH_MS = 60 * 60_000;
const DEFAULT_MAX_OUTPUT = 128_000;

export interface Config {
  apiKeyEnv: Volatile<string>;
  /** The models Paseo lists, in order; empty lists every model in the Vibe catalog. */
  models: Volatile<string[]>;
  retryPolicy: Volatile<RetryPolicyConfig | undefined>;
}

export const Config = z.object({
  apiKeyEnv: z.string().role("credential-ref").default(KEY_REFS[0]!).volatile(),
  models: z.array(z.string()).volatile(),
  retryPolicy: RetryPolicySchema.volatile(),
});

/** pi-ai's thinking-level map for a Vibe model's reasoning levels; `none` turns reasoning off. */
export function mistralVibeThinkingLevelMap(entry: MistralVibeModel): Record<string, string | null> {
  const map: Record<string, string | null> = {};
  if (!entry.reasoning) return map;
  for (const level of THINKING_LEVELS) {
    if (level === "off") map.off = entry.efforts.includes("none") ? "none" : null;
    else map[level] = entry.efforts.includes(level) ? level : null;
  }
  return map;
}

/**
 * The pi-ai model for one Vibe catalog model: Mistral's Chat Completions protocol at the API root,
 * carrying the Vibe metadata header. Vibe streams content as structured blocks in `delta.content`
 * (thinking and text), which pi-ai's `mistral-conversations` protocol parses; its plain
 * `openai-completions` protocol expects string deltas and fails on them.
 */
export function mistralVibePiModel(entry: MistralVibeModel): Model<Api> {
  const reasoning = entry.reasoning && entry.efforts.some((level) => level !== "none");
  return {
    id: entry.id,
    name: entry.name,
    provider: ROUTE,
    input: [...entry.input],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: entry.contextWindow,
    maxTokens: Math.min(entry.contextWindow, DEFAULT_MAX_OUTPUT),
    reasoning,
    ...(reasoning ? { thinkingLevelMap: mistralVibeThinkingLevelMap(entry) } : {}),
    api: "mistral-conversations",
    baseUrl: ORIGIN,
    headers: { ...VIBE_HEADERS },
    compat: { supportsStrictMode: false },
  } as Model<Api>;
}

export async function apply(ctx: Context, config: Config): Promise<void> {
  const log = (message: string) => ctx.logger.warn(`llm-mistral-vibe: ${message}`);
  let catalog: MistralVibeCatalog | undefined;

  const storedKey = async (): Promise<string | undefined> => {
    const credentials = ctx.get("credentials");
    const named = config.apiKeyEnv.get();
    for (const ref of [named, ...KEY_REFS.filter((candidate) => candidate !== named)]) {
      const hit = (await credentials?.resolve(credentialRef(ref)).catch(() => undefined))?.value;
      if (hit) return hit;
    }
    return undefined;
  };
  // The Vibe Code surface decides which models this route serves; the snapshot serves without a key.
  const refresh = async () => {
    const key = await storedKey();
    catalog = key === undefined ? undefined : await loadMistralVibeCatalog(key, log);
  };
  const ready = (async () => {
    // Mistral Vibe's proxy, if set, carries the catalog read as well (ADR 26).
    await installProviderProxies(ctx, log);
    await refresh();
  })().catch((error: unknown) => log(`reading the model catalog failed: ${error instanceof Error ? error.message : String(error)}`));

  const registered = registerPiRoute(ctx, {
    plugin: name,
    route: ROUTE,
    displayName: DISPLAY_NAME,
    defaultBaseURL: ORIGIN,
    keyRefs: KEY_REFS,
    apiKeyEnv: () => config.apiKeyEnv.get(),
    retryPolicy: () => config.retryPolicy.get() as RetryPolicyConfig | undefined,
    models: () => ({
      key: JSON.stringify([catalog?.key ?? null, catalog?.models ?? null]),
      models: availableModels(catalog).map(mistralVibePiModel),
    }),
    listed: () => listedModels(availableModels(catalog), undefined, config.models.get() ?? []).map((model) => model.id),
    ready,
    onKeyChange: () => void refresh(),
  });
  if (!registered) return;
  scheduleRefreshes(ctx, ready, [{ everyMs: () => CATALOG_REFRESH_MS, run: () => void refresh() }]);
}
