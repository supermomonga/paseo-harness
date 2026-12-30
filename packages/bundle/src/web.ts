import type { Context, Volatile } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-credentials";
import {
  WebError,
  WebRuntime,
  type WebFetchProvider,
  type WebFetchRequest,
  type WebFetchResult,
  type WebSearchProvider,
  type WebSearchRequest,
  type WebSearchResult,
} from "@deepseek-ai/dsh-web";
import z from "@deepseek-ai/schemastery";
import { isInternalHostName, hostOf, isInternalUrl } from "./web-internal.js";
import {
  Cooldowns,
  DEFAULT_FETCH_ORDER,
  DEFAULT_SEARCH_ORDER,
  DIRECT_FETCH_ID,
  effectiveOrder,
  fetchRejection,
  searchRejection,
  servedNote,
  titleOf,
  walk,
  WalkAborted,
  WalkFailed,
  WEB_TIMEOUTS,
  type WebCapability,
  type WebEntry,
  type WalkOutcome,
} from "./web-order.js";
import { registerBundleWebProviders, type WebProviderFacts } from "./web-providers.js";

/**
 * dsh's web service, replaced (ADR 32): `web_search` and `web_fetch` walk the search order and the
 * fetch order, each a list of Web providers with a switch, and the next Web provider takes over
 * after an error or an empty result. dsh's tools and every Web provider registered with `web`,
 * DeepSeek's and the Bundle's own (ADR 33), work as with dsh's service.
 */

export interface Config {
  /** The search order, by default ADR 33's. */
  search: Volatile<WebEntry[]>;
  /** The fetch order, by default ADR 33's. */
  fetch: Volatile<WebEntry[]>;
  /** How long one Web provider may take on a search. */
  searchTimeoutMs: Volatile<number>;
  /** How long a search may take across every Web provider it tries. */
  searchTotalTimeoutMs: Volatile<number>;
  fetchTimeoutMs: Volatile<number>;
  fetchTotalTimeoutMs: Volatile<number>;
}

const Entry = z.object({
  id: z.string().required(),
  enabled: z.boolean().default(true),
});

const timeout = (fallback: number, max: number) => z.number().step(1).min(WEB_TIMEOUTS.minMs).max(max).default(fallback).volatile();

const ConfigSchema = z.object({
  search: z.array(Entry).default(DEFAULT_SEARCH_ORDER.map((entry) => ({ ...entry }))).volatile(),
  fetch: z.array(Entry).default(DEFAULT_FETCH_ORDER.map((entry) => ({ ...entry }))).volatile(),
  searchTimeoutMs: timeout(WEB_TIMEOUTS.searchMs, WEB_TIMEOUTS.maxPerProviderMs),
  searchTotalTimeoutMs: timeout(WEB_TIMEOUTS.searchTotalMs, WEB_TIMEOUTS.maxTotalMs),
  fetchTimeoutMs: timeout(WEB_TIMEOUTS.fetchMs, WEB_TIMEOUTS.maxPerProviderMs),
  fetchTotalTimeoutMs: timeout(WEB_TIMEOUTS.fetchTotalMs, WEB_TIMEOUTS.maxTotalMs),
});

/** A row of an order as the Built-in tools tab shows it. */
export interface WebOrderRow {
  readonly id: string;
  readonly enabled: boolean;
  /** False when no Web provider with this id is registered, for example one whose dsh plugin is off. */
  readonly registered: boolean;
  readonly title: string;
  readonly description?: string;
  /** Whether the row could serve a conversation on a DeepSeek model and on another model now. */
  readonly ready?: { readonly deepseekModels: boolean; readonly otherModels: boolean };
  /** The Bundle's facts about its own Web providers: the vendor and whether a key is needed. */
  readonly facts?: WebProviderFacts;
}

export interface WebOrders {
  readonly search: readonly WebOrderRow[];
  readonly fetch: readonly WebOrderRow[];
}

/** A route dsh treats as a DeepSeek model, for asking about conversations on DeepSeek models. */
const DEEPSEEK_ROUTE = "deepseek-official";

type Provider = WebSearchProvider | WebFetchProvider;

/** dsh's registries, private to dsh's class in TypeScript only. */
interface Registries {
  readonly searchProviders: ReadonlyMap<string, WebSearchProvider>;
  readonly fetchProviders: ReadonlyMap<string, WebFetchProvider>;
}

const NONE = { get: () => undefined } as Volatile<string | undefined>;

const escapeHtml = (text: string) => text.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;");

const descriptionOf = (provider: Provider) => {
  const description = provider.description as Record<string, string> | string | undefined;
  return typeof description === "string" ? description : description?.en;
};

export default class PaseoWebRuntime extends WebRuntime {
  static override Config = ConfigSchema as unknown as typeof WebRuntime.Config;
  static inject = ["credentials"];

  private readonly cooldowns = new Cooldowns();
  /** Facts about the Bundle's own Web providers, by capability and id. */
  private readonly facts = new Map<string, WebProviderFacts>();

  constructor(
    ctx: Context,
    private readonly settings: Config,
  ) {
    super(ctx, { searchProvider: NONE, fetchProvider: NONE });
    registerBundleWebProviders(ctx, this, (capability, id, facts) => this.facts.set(`${capability}:${id}`, facts));
  }

  private get registries(): Registries {
    return this as unknown as Registries;
  }

  private providersOf(capability: WebCapability): ReadonlyMap<string, Provider> {
    return capability === "search" ? this.registries.searchProviders : this.registries.fetchProviders;
  }

  /** The order a capability walks: the saved rows, then unlisted Web providers, switched off. */
  order(capability: WebCapability): WebEntry[] {
    const saved = this.settings[capability].get() as readonly WebEntry[] | undefined;
    return effectiveOrder(saved, [...this.providersOf(capability).keys()], capability === "search" ? DEFAULT_SEARCH_ORDER : DEFAULT_FETCH_ORDER);
  }

  /** The order a capability walks with no saved rows, as the Built-in tools tab shows the default. */
  defaultOrder(capability: WebCapability): WebEntry[] {
    return effectiveOrder(undefined, [...this.providersOf(capability).keys()], capability === "search" ? DEFAULT_SEARCH_ORDER : DEFAULT_FETCH_ORDER);
  }

  private budget(capability: WebCapability) {
    return capability === "search"
      ? { perProviderMs: this.settings.searchTimeoutMs.get(), totalMs: this.settings.searchTotalTimeoutMs.get() }
      : { perProviderMs: this.settings.fetchTimeoutMs.get(), totalMs: this.settings.fetchTotalTimeoutMs.get() };
  }

  override async search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
    const outcome = await this.run("search", request.llmProvider, signal, {
      attempt: (provider, attemptSignal) => (provider as WebSearchProvider).search(request, attemptSignal),
      rejects: searchRejection,
    });
    const result = outcome.result as WebSearchResult;
    const note = servedNote("search", outcome);
    const capped = request.maxResults !== undefined && result.sources.length > request.maxResults;
    return {
      ...result,
      content: result.content?.trim() ? `${note}\n\n${result.content}` : note,
      sources: capped ? result.sources.slice(0, request.maxResults) : result.sources,
      truncated: result.truncated || capped,
    };
  }

  override async fetch(request: WebFetchRequest, signal?: AbortSignal): Promise<WebFetchResult> {
    // An internal URL reaches only Direct fetch (ADR 34); the DNS lookup waits until the walk
    // reaches a Web provider that would send the URL out.
    const host = hostOf(request.url);
    let internal: Promise<boolean> | undefined = host !== undefined && isInternalHostName(host) ? Promise.resolve(true) : undefined;
    const outcome = await this.run("fetch", undefined, signal, {
      attempt: (provider, attemptSignal) => (provider as WebFetchProvider).fetch(request, attemptSignal),
      rejects: fetchRejection,
      exclude: async (id) => {
        if (id === DIRECT_FETCH_ID) return undefined;
        internal ??= isInternalUrl(request.url);
        return (await internal) ? "an internal URL, which only Direct fetch may fetch" : undefined;
      },
    });
    const result = outcome.result as WebFetchResult;
    const note = servedNote("fetch", outcome);
    const content = result.body.kind === "html" ? `<p>${escapeHtml(note)}</p>\n${result.body.content}` : `${note}\n\n${result.body.content}`;
    return { ...result, body: { ...result.body, content } };
  }

  private async run(
    capability: WebCapability,
    route: string | undefined,
    signal: AbortSignal | undefined,
    how: {
      attempt: (provider: Provider, signal: AbortSignal) => Promise<WebSearchResult | WebFetchResult>;
      rejects: (result: never) => string | undefined;
      exclude?: (id: string) => Promise<string | undefined>;
    },
  ): Promise<WalkOutcome<WebSearchResult | WebFetchResult>> {
    try {
      return await walk({
        capability,
        order: this.order(capability),
        providers: this.providersOf(capability),
        route,
        signal,
        ...this.budget(capability),
        cooldowns: this.cooldowns,
        attempt: how.attempt,
        rejects: how.rejects as (result: WebSearchResult | WebFetchResult) => string | undefined,
        ...(how.exclude ? { exclude: how.exclude } : {}),
      });
    } catch (error) {
      if (error instanceof WalkAborted) throw new WebError(`web ${capability} aborted`, "WEB_ABORTED");
      if (error instanceof WalkFailed) throw new WebError(error.message, error.skipped.length === 0 ? "WEB_PROVIDER_UNAVAILABLE" : "WEB_PROVIDER_ERROR");
      throw error;
    }
  }

  /** True when any switched-on Web provider could serve the route, so dsh offers the tool. */
  private async anyReady(capability: WebCapability, route: string | undefined): Promise<boolean> {
    const providers = this.providersOf(capability);
    for (const entry of this.order(capability)) {
      if (!entry.enabled) continue;
      const provider = providers.get(entry.id);
      if (provider === undefined) continue;
      try {
        if (provider.available() && ((await provider.ready?.(route)) ?? true)) return true;
      } catch {
        // A Web provider that cannot answer counts as not ready.
      }
    }
    return false;
  }

  override async searchReady(llmProvider?: string): Promise<boolean> {
    return await this.anyReady("search", llmProvider);
  }

  override async fetchReady(llmProvider?: string): Promise<boolean> {
    return await this.anyReady("fetch", llmProvider);
  }

  /** Both orders with what the Built-in tools tab shows about each row. */
  async orders(): Promise<WebOrders> {
    const rows = async (capability: WebCapability): Promise<WebOrderRow[]> => {
      const providers = this.providersOf(capability);
      return await Promise.all(
        this.order(capability).map(async (entry): Promise<WebOrderRow> => {
          const provider = providers.get(entry.id);
          if (provider === undefined) return { ...entry, registered: false, title: titleOf(undefined, entry.id) };
          const description = descriptionOf(provider);
          const facts = this.facts.get(`${capability}:${entry.id}`);
          let ready: WebOrderRow["ready"];
          try {
            const at = async (route: string | undefined) => provider.available() && ((await provider.ready?.(route)) ?? true);
            ready = { deepseekModels: await at(DEEPSEEK_ROUTE), otherModels: await at(undefined) };
          } catch {
            ready = undefined;
          }
          return {
            ...entry,
            registered: true,
            title: titleOf(provider, entry.id),
            ...(description ? { description } : {}),
            ...(ready ? { ready } : {}),
            ...(facts ? { facts } : {}),
          };
        }),
      );
    };
    return { search: await rows("search"), fetch: await rows("fetch") };
  }
}
