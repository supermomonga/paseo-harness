import type { Context } from "@deepseek-ai/cordis";
import { credentialRef } from "@deepseek-ai/dsh-credentials";
import type { WebFetchProvider, WebRuntime, WebSearchProvider } from "@deepseek-ai/dsh-web";
import type { WebCapability } from "./web-order.js";
import { bundleWebProviders, type BundleWebProvider } from "./web-vendors.js";

/** What the Built-in tools tab knows about one of the Bundle's Web providers (ADR 33). */
export interface WebProviderFacts {
  /** The vendor, whose one API key serves both its search and its fetch. */
  readonly vendor: string;
  /** Whether it runs only with the vendor's API key. */
  readonly needsKey: boolean;
}

/**
 * Registers the Bundle's own Web providers with the web service (ADR 33). A keyed one is ready
 * only while dsh's credential store holds the vendor's key; a keyless one is always ready.
 * Environment variables are not used (ADR 62).
 */
export function registerBundleWebProviders(ctx: Context, web: WebRuntime, record: (capability: WebCapability, id: string, facts: WebProviderFacts) => void): void {
  const keyOf = async (provider: BundleWebProvider): Promise<string | undefined> => {
    if (!provider.needsKey) return undefined;
    const resolved = await ctx.credentials.resolve(credentialRef(provider.vendor.keyRef)).catch(() => undefined);
    return resolved?.value?.trim() || undefined;
  };
  const ready = (provider: BundleWebProvider) => async () => !provider.needsKey || (await keyOf(provider)) !== undefined;
  for (const provider of bundleWebProviders()) {
    const facts = { vendor: provider.vendor.id, needsKey: provider.needsKey };
    const { search, fetch } = provider;
    if (search) {
      const registered: WebSearchProvider = {
        id: provider.id,
        title: search.title,
        description: { en: search.description },
        available: () => true,
        ready: ready(provider),
        search: async (request, signal) => search.run(request.query, request.maxResults ?? 10, { key: await keyOf(provider), signal: signal ?? new AbortController().signal }),
      };
      web.registerSearchProvider(registered);
      record("search", provider.id, facts);
    }
    if (fetch) {
      const registered: WebFetchProvider = {
        id: provider.id,
        title: fetch.title,
        description: { en: fetch.description },
        available: () => true,
        ready: ready(provider),
        fetch: async (request, signal) => fetch.run(request.url, { key: await keyOf(provider), signal: signal ?? new AbortController().signal }),
      };
      web.registerFetchProvider(registered);
      record("fetch", provider.id, facts);
    }
  }
}
