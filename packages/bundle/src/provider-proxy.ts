import type { Context } from "@deepseek-ai/cordis";
import { credentialRef } from "@deepseek-ai/dsh-credentials";

/**
 * A proxy per model provider (ADR 26). dsh resolves one proxy policy per process from the
 * environment; this adds a route per provider on top of it. Requests through dsh's pi-ai adapter
 * (every `llm-pi-ai` provider and Command Code) are marked with the provider in a request header,
 * which the process's dispatcher reads, removes, and routes through that provider's proxy.
 * DeepSeek's own adapter has no such hook, so its endpoint host is routed instead. Everything else
 * keeps dsh's policy. Proxy URLs may carry credentials, so they live in dsh's credential store.
 */

/** The credential holding every provider's proxy URL, as a JSON object by provider. */
export const PROXIES_REF = "PASEO_HARNESS_PROXIES";
/** The request header that names a request's provider until the dispatcher removes it. */
export const ROUTE_HEADER = "x-paseo-harness-proxy-route";
/** dsh's DeepSeek route, whose adapter offers no request hook. */
const DEEPSEEK_ROUTE = "deepseek-official";
const STATE = Symbol.for("paseo-harness.provider-proxies");

/** Whether a URL is a proxy dsh can use: HTTP or HTTPS, with a host. */
export function proxyUrlProblem(url: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "Enter a URL such as http://proxy.example:8080.";
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "Only http:// and https:// proxies work; dsh does not support SOCKS.";
  if (parsed.hostname === "") return "The proxy URL needs a host.";
  return undefined;
}

/** A proxy URL with its password hidden, for showing on the Models tab. */
export function maskProxyUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const hidden = parsed.password !== "";
    if (hidden) parsed.password = "hidden";
    const shown = parsed.toString().replace(/\/$/u, "");
    return hidden ? shown.replace(":hidden@", ":•••@") : shown;
  } catch {
    return "(unreadable)";
  }
}

/** The stored proxies by provider; an unreadable value counts as none. */
export function parseProxies(value: string | undefined): Record<string, string> {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1] !== ""));
  } catch {
    return {};
  }
}

type Credentials = { resolve(ref: ReturnType<typeof credentialRef>): Promise<{ value: string } | undefined> };

/** Reads the stored proxies by provider. */
export async function storedProxies(credentials: Credentials | undefined): Promise<Record<string, string>> {
  const value = await credentials?.resolve(credentialRef(PROXIES_REF)).catch(() => undefined);
  return parseProxies(value?.value);
}

// --- the process's routes ----------------------------------------------------------------------

/** The part of an undici dispatcher this module uses. */
interface Dispatcher {
  dispatch(options: DispatchOptions, handler: unknown): boolean;
  close(): Promise<void>;
  destroy(): Promise<void>;
}

interface DispatchOptions {
  origin?: string | URL;
  headers?: unknown;
  [key: string]: unknown;
}

interface ProxyState {
  /** Settles once the routes are installed, or found unnecessary. */
  ready: Promise<void>;
  byProvider: Map<string, Dispatcher>;
  byHost: Map<string, Dispatcher>;
}

const globalState = () => globalThis as unknown as Record<symbol, ProxyState | undefined>;

/**
 * Removes the route header from a request's headers, in whichever shape undici passes them: an
 * array of pairs, a flat array, an iterable, or an object.
 */
export function takeRoute(headers: unknown): { route: string | undefined; headers: unknown } {
  const named = (name: unknown) => typeof name === "string" && name.toLowerCase() === ROUTE_HEADER;
  let route: string | undefined;
  if (Array.isArray(headers)) {
    if (headers.length > 0 && Array.isArray(headers[0])) {
      const kept = (headers as Array<[unknown, unknown]>).filter(([name, value]) => (named(name) ? ((route = String(value)), false) : true));
      return { route, headers: kept };
    }
    const kept: unknown[] = [];
    for (let i = 0; i + 1 < headers.length; i += 2) {
      if (named(headers[i])) route = String(headers[i + 1]);
      else kept.push(headers[i], headers[i + 1]);
    }
    return { route, headers: kept };
  }
  if (headers && typeof headers === "object") {
    const prototype = Object.getPrototypeOf(headers);
    if (prototype !== Object.prototype && prototype !== null && Symbol.iterator in headers) {
      const kept: Array<[string, string]> = [];
      for (const [name, value] of headers as Iterable<[string, string]>) {
        if (named(name)) route = value;
        else kept.push([name, value]);
      }
      return { route, headers: kept };
    }
    const kept: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(headers)) {
      if (named(name)) route = String(value);
      else kept[name] = value;
    }
    return { route, headers: kept };
  }
  return { route, headers };
}

const hostOf = (origin: unknown): string | undefined => {
  try {
    return new URL(String(origin)).hostname.toLowerCase();
  } catch {
    return undefined;
  }
};

/** The base URL DeepSeek's adapter sends to, whose host its proxy routes. */
function deepseekHost(ctx: Context): string | undefined {
  const settings = ctx.get("settings" as never) as { describe(options: { redactSecrets: boolean }): Array<{ ns: unknown; value?: unknown }> } | undefined;
  const value = settings?.describe({ redactSecrets: true }).find((descriptor) => String(descriptor.ns) === "llm-deepseek")?.value as { baseURL?: unknown } | undefined;
  const configured = typeof value?.baseURL === "string" && value.baseURL !== "" ? value.baseURL : undefined;
  return hostOf(configured ?? process.env.DEEPSEEK_BASE_URL ?? "https://api.deepseek.com");
}

/**
 * Installs this process's routes once: one proxy dispatcher per provider with a proxy, built by
 * dsh's own proxy library so it keeps dsh's loopback bypass, and a process dispatcher that sends
 * marked requests through them and everything else through dsh's. Later calls share the first.
 */
export function installProviderProxies(ctx: Context, log: (message: string) => void): Promise<void> {
  const state = globalState();
  const existing = state[STATE];
  if (existing) return existing.ready;
  const byProvider = new Map<string, Dispatcher>();
  const byHost = new Map<string, Dispatcher>();
  const ready = (async () => {
    const proxies = await storedProxies(ctx.get("credentials" as never) as Credentials | undefined);
    const entries = Object.entries(proxies);
    if (entries.length === 0) return;
    const { createRouteDispatcher } = (await import("@deepseek-ai/dsh-http-proxy")) as unknown as {
      createRouteDispatcher(env: { get(name: string): { value: string } | undefined }): Promise<Dispatcher>;
    };
    const undici = (await import("undici")) as unknown as {
      Dispatcher: new () => Dispatcher;
      getGlobalDispatcher(): Dispatcher;
      setGlobalDispatcher(dispatcher: Dispatcher): void;
    };
    for (const [provider, url] of entries) {
      const problem = proxyUrlProblem(url);
      if (problem) {
        log(`The proxy for ${provider} is not used: ${problem}`);
        continue;
      }
      const values: Record<string, string> = { http_proxy: url, https_proxy: url };
      const dispatcher = await createRouteDispatcher({ get: (name) => (values[name.toLowerCase()] ? { value: values[name.toLowerCase()]! } : undefined) });
      byProvider.set(provider, dispatcher);
      if (provider === DEEPSEEK_ROUTE) {
        const host = deepseekHost(ctx);
        if (host) byHost.set(host, dispatcher);
      }
    }
    if (byProvider.size === 0) return;
    const fallback = undici.getGlobalDispatcher();
    class ProviderRoutes extends undici.Dispatcher {
      override dispatch(options: DispatchOptions, handler: unknown): boolean {
        const { route, headers } = takeRoute(options.headers);
        const target = (route !== undefined ? byProvider.get(route) : undefined) ?? byHost.get(hostOf(options.origin) ?? "") ?? fallback;
        return target.dispatch(route === undefined ? options : { ...options, headers }, handler);
      }
      override async close(): Promise<void> {
        await Promise.all([...byProvider.values()].map((dispatcher) => dispatcher.close()));
      }
      override async destroy(): Promise<void> {
        await Promise.all([...byProvider.values()].map((dispatcher) => dispatcher.destroy()));
      }
    }
    undici.setGlobalDispatcher(new ProviderRoutes());
  })().catch((error: unknown) => log(`Provider proxies could not be installed: ${error instanceof Error ? error.message : String(error)}`));
  state[STATE] = { ready, byProvider, byHost };
  return ready;
}

/** Marks a request to a provider with a proxy, so the dispatcher routes it through that proxy. */
export function markProxyRoute(provider: string, headers: Headers): Headers {
  if (globalState()[STATE]?.byProvider.has(provider)) headers.set(ROUTE_HEADER, provider);
  return headers;
}

/** The route header for one of this harness's own requests to a provider, or none. */
export function proxyRouteHeaders(provider: string): Record<string, string> {
  return globalState()[STATE]?.byProvider.has(provider) ? { [ROUTE_HEADER]: provider } : {};
}
