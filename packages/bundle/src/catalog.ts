import type { Context } from "@deepseek-ai/cordis";
import type { LlmResolvedModelInfo, ReasoningEffortId } from "@deepseek-ai/dsh-llm";
import type { ProviderCatalog, ProviderModel, ProviderThinkingOption } from "@getpaseo/plugin/server/provider";
import { ROUTER_PROVIDER } from "../../provider/server/protocol.js";
import { hiddenRoutes } from "../../provider/shared/router-rules.js";
import { DEFAULT_MODE, MODES } from "./modes.js";
import type { RouterService } from "./router.js";

/** A Route as Paseo names it: `<dsh provider>/<dsh model>`. Paseo splits a model ID at its first slash only. */
export interface Route {
  readonly provider: string;
  readonly model: string;
}

export const routeId = (route: Route): string => `${route.provider}/${route.model}`;

export function parseRouteId(id: string | undefined | null): Route | undefined {
  if (!id) return undefined;
  const slash = id.indexOf("/");
  if (slash <= 0 || slash === id.length - 1) return undefined;
  return { provider: id.slice(0, slash), model: id.slice(slash + 1) };
}

/** The thinking option ID for "use the model's default effort". */
export const DEFAULT_THINKING = "default";

export interface RouteDetails {
  readonly model: ProviderModel;
  readonly info?: LlmResolvedModelInfo;
}

const RESOLVE_TIMEOUT_MS = 8_000;

async function resolveInfo(ctx: Context, route: Route): Promise<LlmResolvedModelInfo | undefined> {
  const signal = AbortSignal.timeout(RESOLVE_TIMEOUT_MS);
  try {
    return await ctx.llm.resolveModelInfo(route.provider, route.model, signal);
  } catch {
    return undefined;
  }
}

export function thinkingOptionsOf(info: LlmResolvedModelInfo | undefined): ProviderThinkingOption[] {
  const efforts = info?.reasoning?.efforts ?? [];
  if (efforts.length === 0) return [];
  return [
    { id: DEFAULT_THINKING, label: "Default", description: "The model's own default effort", isDefault: true },
    ...efforts.map((effort) => ({
      id: String(effort.id),
      label: effort.name,
      ...(effort.description ? { description: effort.description } : {}),
    })),
  ];
}

/** The Model Routers of this dsh process (ADR 35), when its router row runs. */
export const routerServiceOf = (ctx: Context): RouterService | undefined => ctx.get("paseoHarnessRouter" as never) as RouterService | undefined;

/** The thinking options Paseo shows for a Route: a Router offers Router Default and its first Route's levels. */
export async function thinkingOptionsFor(ctx: Context, route: Route, info: LlmResolvedModelInfo | undefined): Promise<ProviderThinkingOption[]> {
  if (route.provider !== ROUTER_PROVIDER) return thinkingOptionsOf(info);
  return (await routerServiceOf(ctx)?.thinkingOptions(route.model).catch(() => undefined)) ?? [];
}

export function reasoningEffortOf(thinkingOption: string | undefined | null): ReasoningEffortId | undefined {
  return !thinkingOption || thinkingOption === DEFAULT_THINKING ? undefined : (thinkingOption as ReasoningEffortId);
}

/**
 * The Routes that Model Routers keep out of the model picker (ADR 36), by Paseo model ID, each with
 * the model ID of the first Router that hides it.
 */
export function hiddenRouteIds(ctx: Context): Map<string, string> {
  const hidden = hiddenRoutes(routerServiceOf(ctx)?.routers() ?? []);
  return new Map([...hidden].map(([key, router]) => [key, routeId({ provider: ROUTER_PROVIDER, model: router })]));
}

/**
 * Every Route dsh knows in the Harness Home, but those in `hidden`. With `resolve`, each Route's
 * thinking options and context window are looked up as well, which can take a network request
 * per model.
 */
export async function listRoutes(ctx: Context, options: { resolve?: boolean; hidden?: ReadonlyMap<string, string> } = {}): Promise<RouteDetails[]> {
  const resolve = options.resolve ?? true;
  const routes: RouteDetails[] = [];
  // Model Routers come first in the picker (ADR 35).
  const providers = ctx.llm.listProviders().sort((a, b) => Number(b.id === ROUTER_PROVIDER) - Number(a.id === ROUTER_PROVIDER));
  for (const provider of providers) {
    let models: Awaited<ReturnType<Context["llm"]["listModels"]>>;
    try {
      models = await ctx.llm.listModels(provider.id);
    } catch {
      continue;
    }
    const shown = options.hidden === undefined ? models : models.filter((entry) => !options.hidden!.has(routeId({ provider: provider.id, model: entry.id })));
    const details = await Promise.all(
      shown.map(async (entry) => {
        const route = { provider: provider.id, model: entry.id };
        const info = resolve ? await resolveInfo(ctx, route) : undefined;
        const thinkingOptions = resolve ? await thinkingOptionsFor(ctx, route, info) : [];
        const model: ProviderModel = {
          id: routeId(route),
          label: `${entry.name} (${provider.name})`,
          ...(entry.description ? { description: entry.description } : {}),
          ...(info?.context?.contextWindow ? { contextWindowMaxTokens: info.context.contextWindow } : {}),
          ...(thinkingOptions.length > 0 ? { thinkingOptions, defaultThinkingOptionId: DEFAULT_THINKING } : {}),
          metadata: { images: entry.inputModalities?.includes("image") ?? false },
        };
        return { model, ...(info ? { info } : {}) };
      }),
    );
    routes.push(...details);
  }
  return routes;
}

/**
 * The Route a session uses when Paseo names none: dsh's own default when it is listed; when a
 * Model Router hides it, that Router (ADR 36); else the first model that is not a Router.
 */
export function defaultRoute(routes: readonly RouteDetails[], preferred?: Route, hidden?: ReadonlyMap<string, string>): string | undefined {
  const ids = routes.map((route) => route.model.id);
  if (preferred) {
    const id = routeId(preferred);
    if (ids.includes(id)) return id;
    const router = hidden?.get(id);
    if (router !== undefined && ids.includes(router)) return router;
  }
  return ids.find((id) => parseRouteId(id)?.provider !== ROUTER_PROVIDER) ?? ids[0];
}

export async function buildCatalog(ctx: Context, preferred?: Route): Promise<ProviderCatalog> {
  const hidden = hiddenRouteIds(ctx);
  const routes = await listRoutes(ctx, { hidden });
  const defaultModel = defaultRoute(routes, preferred, hidden);
  return {
    models: routes.map((route) => (route.model.id === defaultModel ? { ...route.model, isDefault: true } : route.model)),
    modes: MODES.map((mode) => mode.mode),
    thinkingOptions: [],
    ...(defaultModel ? { defaultModel } : {}),
    defaultMode: DEFAULT_MODE,
  };
}
