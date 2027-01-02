import type { Context, Volatile } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/cordis-plugin-loader";
import { credentialRef } from "@deepseek-ai/dsh-credentials";
import { RetryPolicySchema, type RetryPolicyConfig } from "@deepseek-ai/dsh-llm";
import z from "@deepseek-ai/schemastery";
import type { Api, Model } from "@earendil-works/pi-ai";
import { listedModels } from "./commandcode-catalog.js";
import {
  AUTO_ID,
  availableModels,
  fireworksPiFamilyModel,
  fireworksPiModel,
  KEY_REFS,
  loadFireworksNexusCatalog,
  OPENAI_BASE,
  ROUTE,
  type FireworksNexusCatalog,
  type FireworksNexusModel,
} from "./fireworks-nexus-catalog.js";
import { registerPiRoute, scheduleRefreshes, THINKING_LEVELS } from "./pi-route.js";
import { installProviderProxies } from "./provider-proxy.js";

export {
  availableModels,
  AUTO_MODEL,
  parseNexusCatalog,
  parseNexusPlans,
  planLimitsToAuto,
  selectNexusCodingRows,
  type FireworksNexusCatalog,
  type FireworksNexusModel,
  type FireworksNexusPlan,
} from "./fireworks-nexus-catalog.js";

/**
 * Fireworks Nexus as the `fireworks-nexus` route (ADR 54). Nexus accounts and keys are separate
 * from Fireworks platform accounts; its requests use `api.fireworks.ai` and its own
 * `FIREWORKS_NEXUS_API_KEY` reference, leaving the built-in `fireworks` route and `FIREWORKS_API_KEY`
 * for the platform. Nexus Auto (`auto`) is always served; the coding models Fireworks lists are
 * served when the account's plan allows choosing them. Requests go through dsh's pi-ai adapter,
 * using the protocol and limits pi-ai's Fireworks catalog describes for each model.
 */

export const name = "llm-fireworks-nexus";
export const inject = ["llm", "credentials"];

const DISPLAY_NAME = "Fireworks Nexus";
const REFRESH_MS = 15 * 60_000;

export interface Config {
  apiKeyEnv: Volatile<string>;
  /** The models Paseo lists, in order; empty lists every model Fireworks Nexus serves. */
  models: Volatile<string[]>;
  retryPolicy: Volatile<RetryPolicyConfig | undefined>;
}

export const Config = z.object({
  apiKeyEnv: z.string().role("credential-ref").default(KEY_REFS[0]!).volatile(),
  models: z.array(z.string()).volatile(),
  retryPolicy: RetryPolicySchema.volatile(),
});

/** pi-ai's thinking-level map for a model neither pi-ai's Fireworks catalog nor a known family describes. */
export function nexusThinkingLevelMap(entry: Pick<FireworksNexusModel, "efforts">): Record<string, string | null> {
  const map: Record<string, string | null> = {};
  for (const level of THINKING_LEVELS) {
    if (level === "off") map.off = entry.efforts.includes("none") ? "none" : null;
    else map[level] = entry.efforts.includes(level) ? level : null;
  }
  return map;
}

/** The pi-ai model for one Fireworks Nexus model. */
export function nexusPiModel(entry: FireworksNexusModel): Model<Api> {
  // Known Fireworks models keep the wire, compatibility flags, limits, and levels pi-ai's
  // Fireworks catalog gives them; only the route and short gateway id differ.
  if (entry.id !== AUTO_ID) {
    const known = fireworksPiModel(entry.id);
    if (known !== undefined) {
      return {
        ...known,
        id: entry.id,
        name: entry.name || known.name,
        provider: ROUTE,
      } as Model<Api>;
    }
  }
  const reasoning = entry.reasoning;
  const auto = entry.id === AUTO_ID;
  const family = auto ? undefined : fireworksPiFamilyModel(entry.id);
  const compat = {
    supportsStore: false,
    supportsDeveloperRole: false,
    supportsReasoningEffort: reasoning,
    maxTokensField: "max_tokens",
    supportsStrictMode: false,
    sendSessionAffinityHeaders: true,
    supportsLongCacheRetention: false,
    // Nexus Auto can route a turn to Kimi, whose assistant history must carry reasoning_content.
    ...(auto ? { requiresReasoningContentOnAssistantMessages: true, thinkingFormat: "openai" as const, supportsMidConvoSystemMessages: true, supportsMidConvoToolAdditions: true } : {}),
  };
  const thinkingLevelMap = auto
    ? { off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" }
    : reasoning
      ? (family?.thinkingLevelMap ?? nexusThinkingLevelMap(entry))
      : undefined;
  return {
    id: entry.id,
    name: entry.name,
    provider: ROUTE,
    input: [...entry.input],
    cost: entry.cost,
    contextWindow: entry.contextWindow,
    maxTokens: Math.min(entry.contextWindow, entry.maxTokens),
    reasoning,
    ...(thinkingLevelMap === undefined ? {} : { thinkingLevelMap }),
    api: "openai-completions",
    baseUrl: OPENAI_BASE,
    compat,
  } as Model<Api>;
}

export async function apply(ctx: Context, config: Config): Promise<void> {
  const log = (message: string) => ctx.logger.warn(`llm-fireworks-nexus: ${message}`);
  let catalog: FireworksNexusCatalog | undefined;

  const storedKey = async (): Promise<string | undefined> => {
    const credentials = ctx.get("credentials");
    const named = config.apiKeyEnv.get();
    for (const ref of [named, ...KEY_REFS.filter((candidate) => candidate !== named)]) {
      const hit = (await credentials?.resolve(credentialRef(ref)).catch(() => undefined))?.value;
      if (hit) return hit;
    }
    return undefined;
  };
  // The key's plan decides whether open models follow Nexus Auto; without it, Auto alone serves.
  const refresh = async () => {
    const key = await storedKey();
    catalog = key === undefined ? undefined : await loadFireworksNexusCatalog(key, log);
  };
  const ready = (async () => {
    // Fireworks Nexus's proxy, if set, carries the catalog read as well (ADR 26).
    await installProviderProxies(ctx, log);
    await refresh();
  })().catch((error: unknown) => log(`reading the model catalog failed: ${error instanceof Error ? error.message : String(error)}`));

  const registered = registerPiRoute(ctx, {
    plugin: name,
    route: ROUTE,
    displayName: DISPLAY_NAME,
    defaultBaseURL: OPENAI_BASE,
    keyRefs: KEY_REFS,
    apiKeyEnv: () => config.apiKeyEnv.get(),
    retryPolicy: () => config.retryPolicy.get() as RetryPolicyConfig | undefined,
    models: () => ({
      key: JSON.stringify([catalog?.key ?? null, catalog?.fetchedAt ?? 0, catalog?.plan ?? null, catalog?.models.map((model) => model.id) ?? null]),
      models: availableModels(catalog).map(nexusPiModel),
    }),
    listed: () => {
      const served = availableModels(catalog);
      const listed = listedModels(served, undefined, config.models.get() ?? []).map((model) => model.id);
      // A plan that drops model choice still serves Nexus Auto even if the chosen list names only open models.
      return listed.length > 0 ? listed : served.filter((model) => model.id === AUTO_ID).map((model) => model.id);
    },
    ready,
    onKeyChange: () => void refresh(),
  });
  if (!registered) return;
  scheduleRefreshes(ctx, ready, [{ everyMs: () => REFRESH_MS, run: () => void refresh() }]);
}
