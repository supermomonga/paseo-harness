import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/cordis-plugin-loader";
import { credentialRef, normalizeApiKey } from "@deepseek-ai/dsh-credentials";
import { INVALID_CREDENTIAL_CODE, LlmError, resolveImageAttachmentAccess, resolveRetryPolicy, type LlmConfigurableProvider, type LlmModelInfo, type RetryPolicyConfig } from "@deepseek-ai/dsh-llm";
import { PiAiAdapter, type ResolvedPiAiProviderProfile } from "@deepseek-ai/dsh-llm-pi-ai";
import type { Api, Model, Provider } from "@earendil-works/pi-ai";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { mistralConversationsApi } from "@earendil-works/pi-ai/api/mistral-conversations.lazy";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { createProvider } from "@earendil-works/pi-ai/models";
import { markProxyRoute } from "./provider-proxy.js";

/**
 * A provider route the Bundle serves itself on dsh's pi-ai adapter, from a catalog the provider
 * publishes (ADR 19, ADR 27): Command Code and Experiential Labs. Each model picks its own wire,
 * the listing shows the models the user may and chose to use, and requests carry the provider's
 * proxy mark (ADR 26).
 */

export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

/** A pi-ai provider serving these models over Anthropic Messages, Chat Completions, and Mistral Chat Completions. */
export function piProvider(route: string, displayName: string, baseUrl: string, models: Model<Api>[]): Provider {
  return createProvider({
    id: route,
    name: displayName,
    baseUrl,
    // The adapter resolves the key through dsh's credentials and hands it to each request.
    auth: { apiKey: { name: displayName, resolve: ({ credential }) => Promise.resolve({ auth: credential?.key === undefined ? {} : { apiKey: credential.key }, source: displayName }) } },
    models,
    api: {
      "anthropic-messages": anthropicMessagesApi(),
      "openai-completions": openAICompletionsApi(),
      "mistral-conversations": mistralConversationsApi(),
    },
  } as Parameters<typeof createProvider>[0]) as Provider;
}

/** The stored key, trimmed. A key no HTTP header can carry fails here, naming the reference to fix. */
function usableApiKey(raw: string, plugin: string, ref: string): string {
  const checked = normalizeApiKey(raw);
  if (checked.ok) return checked.value;
  throw new LlmError(
    checked.reason === "empty"
      ? `${plugin}: the API key resolved from ${ref} is blank; set ${ref} to the raw key on the plugin's Models tab`
      : `${plugin}: the API key resolved from ${ref} contains characters no HTTP header can carry; set ${ref} to the raw key alone on the plugin's Models tab`,
    INVALID_CREDENTIAL_CODE,
  );
}

type AdapterOptions = ConstructorParameters<typeof PiAiAdapter>[0];

/**
 * dsh's pi-ai adapter, listing only the models the user may and chose to use, in order. A model
 * left out of the list still serves a request that names it, such as an agent's earlier choice,
 * so narrowing the list never breaks a running agent. Listing and resolving wait until the
 * catalog is read, so the route can register before it is.
 */
class RouteAdapter extends PiAiAdapter {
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

export interface PiRouteOptions {
  /** The dsh plugin's name, for messages. */
  plugin: string;
  route: string;
  displayName: string;
  /** The endpoint the Models tab shows. */
  defaultBaseURL: string;
  /** The credential references tried after the configured one, in order. */
  keyRefs: readonly string[];
  apiKeyEnv: () => string;
  retryPolicy: () => RetryPolicyConfig | undefined;
  /** The served models, with a key that changes whenever they do. */
  models: () => { key: string; models: Model<Api>[]; catalogError?: string };
  /** The model IDs Paseo lists, in order. */
  listed: () => readonly string[];
  /** Settles once the catalog is read. */
  ready: Promise<unknown>;
  /** Called when the configured key reference changes. */
  onKeyChange?: () => void;
}

/**
 * Registers the route and its configurable-provider entry. Returns false, after logging why, when
 * another plugin already owns the route, such as a hand-written `llm-pi-ai` provider.
 */
export function registerPiRoute(ctx: Context, options: PiRouteOptions): boolean {
  const settingsNs = ctx.fiber.entry?.options.id ?? options.plugin;
  let memo: { key: string; profiles: ReadonlyMap<string, ResolvedPiAiProviderProfile> } | undefined;

  const profiles = (): ReadonlyMap<string, ResolvedPiAiProviderProfile> => {
    const served = options.models();
    const apiKeyEnv = options.apiKeyEnv();
    const retryPolicy = options.retryPolicy();
    const key = JSON.stringify([served.key, apiKeyEnv, retryPolicy ?? null]);
    if (memo?.key === key) return memo.profiles;
    const profile = {
      provider: options.route,
      displayName: options.displayName,
      apiKeyEnv: credentialRef(apiKeyEnv),
      streamIdleTimeoutMs: 300_000,
      maxRequestImageBytes: 20_971_520,
      maxRequestImages: 50,
      imageOffloadCountQuantum: 20,
      requestImageBudgetCount: 20,
      requestImagePixelBudget: 4_194_304,
      maxImageBytes: 1_048_576,
      retryPolicy: resolveRetryPolicy(retryPolicy, `${options.plugin}: retryPolicy`),
      // Hand each model's output cap to dsh as its default, so dsh's output-cap fitting
      // runs and annotates a cut turn for the compaction recovery. pi-ai still applies its
      // own context clamp inside the adapter.
      configuredMaxTokens: new Map(served.models.map((model) => [model.id, model.maxTokens])),
      modelErrors: new Map(),
      piProvider: piProvider(options.route, options.displayName, options.defaultBaseURL, served.models),
      ...(served.catalogError ? { catalogError: served.catalogError } : {}),
    } satisfies ResolvedPiAiProviderProfile;
    memo = { key, profiles: new Map([[options.route, profile]]) };
    return memo.profiles;
  };

  const resolveApiKey = async (_provider: string, profile: ResolvedPiAiProviderProfile): Promise<string | undefined> => {
    const credentials = ctx.get("credentials");
    const refs = [String(profile.apiKeyEnv), ...options.keyRefs.filter((ref) => ref !== String(profile.apiKeyEnv))];
    for (const ref of refs) {
      const hit = (await credentials?.resolve(credentialRef(ref)))?.value;
      if (hit) return usableApiKey(hit, options.plugin, ref);
    }
    throw new LlmError(`${options.plugin}: no ${options.displayName} API key; store ${refs[0]} on the plugin's Models tab`, "MISSING_CREDENTIAL");
  };

  const adapter = new RouteAdapter(
    {
      profiles,
      resolveApiKey,
      prepareHeaders: (request, headers) => markProxyRoute(request.provider, headers),
      // A prompt's images live in dsh's attachment store; without it the adapter rejects every image.
      resolveAttachments: () => ctx.get("attachments"),
      resolveImageAccess: (attachments, ref) => resolveImageAttachmentAccess(attachments, (hostPath) => ctx.get("fs")?.processPathFromHostPath(hostPath), ref),
      // Bundled routes resolve their keys through dsh's credential service, not pi-ai's own store.
      auth: {
        credentials: {
          read: () => Promise.resolve(undefined),
          list: () => Promise.resolve([]),
          modify: (_providerId, fn) => fn(undefined),
          delete: () => Promise.resolve(),
        },
        authContext: { env: () => Promise.resolve(undefined), fileExists: () => Promise.resolve(false) },
      },
    },
    options.ready,
    options.listed,
  );

  const directory: LlmConfigurableProvider = {
    provider: options.route,
    displayName: options.displayName,
    settingsNs,
    settingsPath: [],
    declared: false,
    defaultBaseURL: options.defaultBaseURL,
    nativeAuth: { env: [...options.keyRefs], oauth: false },
  };
  try {
    const registration = ctx.llm.registerAdapter([options.route], adapter);
    ctx.llm.registerConfigurableProviders([directory]);
    let retryFacts = JSON.stringify(options.retryPolicy() ?? null);
    let keyFacts = options.apiKeyEnv();
    ctx.on("loader/volatile-update", () => {
      const next = JSON.stringify(options.retryPolicy() ?? null);
      // The registry captures each route's retry policy at registration.
      if (next !== retryFacts) {
        registration.replace([options.route]);
        retryFacts = next;
      }
      if (options.apiKeyEnv() !== keyFacts) {
        keyFacts = options.apiKeyEnv();
        options.onKeyChange?.();
      }
    });
    return true;
  } catch (error) {
    ctx.logger.error(
      `${options.plugin}: the "${options.route}" route is already registered, for example by a hand-written llm-pi-ai provider; remove that provider to use the bundled one (${error instanceof Error ? error.message : String(error)})`,
    );
    return false;
  }
}

/** Runs refreshers on intervals once `ready` settles, until the plugin stops. */
export function scheduleRefreshes(ctx: Context, ready: Promise<unknown>, refreshers: ReadonlyArray<{ everyMs: () => number; run: () => void }>): void {
  const timers: ReturnType<typeof setInterval>[] = [];
  let stopped = false;
  void ready.then(() => {
    if (stopped) return;
    for (const refresher of refreshers) {
      const timer = setInterval(refresher.run, refresher.everyMs());
      timer.unref?.();
      timers.push(timer);
    }
  });
  ctx.effect(() => () => {
    stopped = true;
    for (const timer of timers) clearInterval(timer);
  });
}
