import type { Context, Volatile } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/cordis-plugin-loader";
import { credentialRef } from "@deepseek-ai/dsh-credentials";
import { assertUsableApiKey, LlmError, resolveRetryPolicy, RetryPolicySchema, type LlmConfigurableProvider, type LlmModelInfo, type RetryPolicyConfig } from "@deepseek-ai/dsh-llm";
import { PiAiAdapter, type ResolvedPiAiProviderProfile } from "@deepseek-ai/dsh-llm-pi-ai";
import z from "@deepseek-ai/schemastery";
import type { Api, Model, Provider } from "@earendil-works/pi-ai";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { createProvider } from "@earendil-works/pi-ai/models";
import { installProviderProxies, markProxyRoute } from "./provider-proxy.js";
import { API_ROOT, KEY_REFS, listedModels, loadCatalog, loadPlan, OPENAI_BASE, type Catalog, type CatalogModel, type PlanReading } from "./commandcode-catalog.js";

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
const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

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
      compat: { supportsEagerToolInputStreaming: false, supportsLongCacheRetention: false, supportsCacheControlOnTools: false, ...(reasoning ? { forceAdaptiveThinking: true } : {}) },
    } as Model<Api>;
  return {
    ...base,
    api: "openai-completions",
    baseUrl: OPENAI_BASE,
    compat: { supportsStore: false, supportsDeveloperRole: false, supportsReasoningEffort: reasoning, maxTokensField: "max_tokens" },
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

type AdapterOptions = ConstructorParameters<typeof PiAiAdapter>[0];

/**
 * dsh's pi-ai adapter, listing only the models the plan includes or the user chose, in order. A
 * model left out of the list still serves a request that names it, such as an agent's earlier
 * choice, so narrowing the list never breaks a running agent. Listing and resolving wait until
 * the catalog and the plan are read, so the route can register before they are.
 */
class CommandCodeAdapter extends PiAiAdapter {
  readonly #ready: Promise<unknown>;
  readonly #listed: () => readonly string[];

  constructor(options: AdapterOptions, ready: Promise<unknown>, listed: () => readonly string[]) {
    super(options);
    this.#ready = ready;
    this.#listed = listed;
  }

  override async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    await this.#ready;
    const models = await super.listModels(provider);
    const rank = new Map(this.#listed().map((id, index) => [id, index]));
    return models.filter((model) => rank.has(model.id)).sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
  }

  override async resolveModel(...args: Parameters<PiAiAdapter["resolveModel"]>): ReturnType<PiAiAdapter["resolveModel"]> {
    await this.#ready;
    return super.resolveModel(...args);
  }
}

// --- plugin -----------------------------------------------------------------------------------

export async function apply(ctx: Context, config: Config): Promise<void> {
  const settingsNs = ctx.fiber.entry?.options.id ?? name;
  const log = (message: string) => ctx.logger.warn(`llm-commandcode: ${message}`);
  let catalog: Catalog | undefined;
  let plan: PlanReading | undefined;
  let memo: { key: string; profiles: ReadonlyMap<string, ResolvedPiAiProviderProfile> } | undefined;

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

  const listed = (): string[] =>
    listedModels(servedModels(catalog, { zdrOnly: config.zdrOnly.get() }), plan?.planId, config.models.get() ?? []).map((model) => model.id);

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

  const adapter = new CommandCodeAdapter(
    {
      profiles,
      resolveApiKey,
      prepareHeaders: (request, headers) => markProxyRoute(request.provider, headers),
      auth: {
        credentials: { read: () => Promise.resolve(undefined), write: () => Promise.resolve(), delete: () => Promise.resolve() },
        authContext: { env: () => Promise.resolve(undefined), fileExists: () => Promise.resolve(false) },
      } as unknown as AdapterOptions["auth"],
    },
    ready,
    listed,
  );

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
    let keyFacts = config.apiKeyEnv.get();
    ctx.on("loader/volatile-update", () => {
      const next = JSON.stringify(config.retryPolicy.get() ?? null);
      // The registry captures each route's retry policy at registration.
      if (next !== retryFacts) {
        registration.replace([ROUTE]);
        retryFacts = next;
      }
      if (config.apiKeyEnv.get() !== keyFacts) {
        keyFacts = config.apiKeyEnv.get();
        void refreshPlan();
      }
    });
  } catch (error) {
    ctx.logger.error(
      `llm-commandcode: the "${ROUTE}" route is already registered, for example by a hand-written llm-pi-ai provider; remove that provider to use the bundled one (${error instanceof Error ? error.message : String(error)})`,
    );
    return;
  }

  // A long-running session follows the catalog as Command Code updates it, and the plan.
  const timers: ReturnType<typeof setInterval>[] = [];
  let stopped = false;
  void ready.then(() => {
    if (stopped) return;
    timers.push(
      setInterval(
        () =>
          void loadCatalog(log).then((next) => {
            if (next && next.fetchedAt !== catalog?.fetchedAt) catalog = next;
          }),
        (catalog?.refreshAfterSeconds ?? DEFAULT_REFRESH_SECONDS) * 1000,
      ),
      setInterval(() => void refreshPlan(), PLAN_CHECK_MS),
    );
    for (const timer of timers) timer.unref?.();
  });
  ctx.effect(() => () => {
    stopped = true;
    for (const timer of timers) clearInterval(timer);
  });
}
