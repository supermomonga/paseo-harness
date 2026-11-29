import type { Context } from "@deepseek-ai/cordis";
import type { LlmResolvedModelInfo, ReasoningEffortId } from "@deepseek-ai/dsh-llm";
import type { ProviderCatalog, ProviderModel, ProviderThinkingOption } from "@getpaseo/plugin/server/provider";
import { DEFAULT_MODE, MODES } from "./modes.js";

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

export function reasoningEffortOf(thinkingOption: string | undefined | null): ReasoningEffortId | undefined {
  return !thinkingOption || thinkingOption === DEFAULT_THINKING ? undefined : (thinkingOption as ReasoningEffortId);
}

/**
 * Every Route dsh knows in the Harness Home. With `resolve`, each Route's thinking options and
 * context window are looked up as well, which can take a network request per model.
 */
export async function listRoutes(ctx: Context, options: { resolve?: boolean } = {}): Promise<RouteDetails[]> {
  const resolve = options.resolve ?? true;
  const routes: RouteDetails[] = [];
  for (const provider of ctx.llm.listProviders()) {
    let models: Awaited<ReturnType<Context["llm"]["listModels"]>>;
    try {
      models = await ctx.llm.listModels(provider.id);
    } catch {
      continue;
    }
    const details = await Promise.all(
      models.map(async (entry) => {
        const route = { provider: provider.id, model: entry.id };
        const info = resolve ? await resolveInfo(ctx, route) : undefined;
        const thinkingOptions = thinkingOptionsOf(info);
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

/** The Route a session uses when Paseo names none: dsh's own default when it is listed. */
export function defaultRoute(routes: readonly RouteDetails[], preferred?: Route): string | undefined {
  const ids = routes.map((route) => route.model.id);
  if (preferred && ids.includes(routeId(preferred))) return routeId(preferred);
  return ids[0];
}

export async function buildCatalog(ctx: Context, preferred?: Route): Promise<ProviderCatalog> {
  const routes = await listRoutes(ctx);
  const defaultModel = defaultRoute(routes, preferred);
  return {
    models: routes.map((route) => (route.model.id === defaultModel ? { ...route.model, isDefault: true } : route.model)),
    modes: MODES.map((mode) => mode.mode),
    thinkingOptions: [],
    ...(defaultModel ? { defaultModel } : {}),
    defaultMode: DEFAULT_MODE,
  };
}
