import type { Context } from "@deepseek-ai/cordis";
import type { SettingsDescriptor } from "@deepseek-ai/dsh-settings";
import {
  ROUTER_DEFAULT_THINKING,
  ROUTER_PROVIDER,
  type RouterConfig,
  type RouterRouteChoice,
  type RouterSettingsState,
} from "../../provider/server/protocol.js";
import { routersProblem } from "../../provider/shared/router-rules.js";
import { listRoutes } from "./catalog.js";
import { versionOf } from "./models-settings.js";

/**
 * The Model Routers the Model Router tab edits (ADR 35): the `routers` field of this Bundle's
 * paseo-harness-router row, which dsh's settings service writes to the Harness Profile's
 * cordis.patch.yml like the Built-in tools tab's fields.
 */

export const ROUTER_NS = "paseo-harness-router";

const descriptorOf = (ctx: Context): SettingsDescriptor | undefined =>
  ctx.settings.describe({ redactSecrets: true }).find((descriptor) => String(descriptor.ns) === ROUTER_NS);

const text = (value: unknown, fallback = ""): string => (typeof value === "string" ? value : fallback);

/** A Router as the tab saves it: trimmed, with every field present but `hideRoutes`, which is written only when on. */
export function normalizeRouter(value: unknown): RouterConfig {
  const router = (value ?? {}) as Partial<Record<keyof RouterConfig, unknown>>;
  const routes = Array.isArray(router.routes) ? router.routes : [];
  return {
    id: text(router.id),
    name: text(router.name).trim(),
    returnTo: router.returnTo === "turn" ? "turn" : "request",
    ...(router.hideRoutes === true ? { hideRoutes: true } : {}),
    routes: routes.map((entry) => {
      const route = (entry ?? {}) as Record<string, unknown>;
      return {
        provider: text(route.provider),
        model: text(route.model),
        enabled: route.enabled !== false,
        effort: text(route.effort, ROUTER_DEFAULT_THINKING) || ROUTER_DEFAULT_THINKING,
      };
    }),
  };
}

function storedRouters(descriptor: SettingsDescriptor | undefined): RouterConfig[] {
  const routers = (descriptor?.value as { routers?: unknown } | undefined)?.routers;
  return Array.isArray(routers) ? routers.map(normalizeRouter) : [];
}

/** The Routers, and every Route a Router can use, with its reasoning levels. */
export async function routerSettings(ctx: Context): Promise<RouterSettingsState> {
  const descriptor = descriptorOf(ctx);
  const names = new Map(ctx.llm.listProviders().map((provider) => [provider.id, provider.name]));
  const routes: RouterRouteChoice[] = [];
  for (const { model, info } of await listRoutes(ctx, { resolve: true })) {
    const slash = model.id.indexOf("/");
    const provider = model.id.slice(0, slash);
    if (provider === ROUTER_PROVIDER) continue;
    routes.push({
      provider,
      model: model.id.slice(slash + 1),
      label: model.label,
      providerName: names.get(provider) ?? provider,
      efforts: (info?.reasoning?.efforts ?? []).map((effort) => ({ id: String(effort.id), label: effort.name })),
      ...(info?.context?.contextWindow ? { contextWindow: info.context.contextWindow } : {}),
      images: model.metadata?.images === true,
    });
  }
  return { available: descriptor !== undefined, version: versionOf(descriptor), routers: storedRouters(descriptor), routes };
}

/** Saves the whole list of Routers. Refuses a write from a screen that read older settings. */
export async function applyRouterSettings(ctx: Context, routers: readonly RouterConfig[], version: string): Promise<RouterSettingsState> {
  const next = routers.map(normalizeRouter);
  const problem = routersProblem(next);
  if (problem !== undefined) throw new Error(problem);
  const descriptor = descriptorOf(ctx);
  if (descriptor === undefined) throw new Error("The Bundle's paseo-harness-router plugin is not loaded, so Model Routers cannot be saved.");
  if (versionOf(descriptor) !== version) throw new Error("The Model Routers changed after the screen loaded them. Reload and try again.");
  const stored = (descriptor.user as { routers?: unknown } | undefined)?.routers;
  if (next.length > 0) await ctx.settings.mutate(ROUTER_NS, [{ op: "set", path: ["routers"], value: next }], descriptor.revision);
  else if (stored !== undefined) await ctx.settings.mutate(ROUTER_NS, [{ op: "unset", path: ["routers"] }], descriptor.revision);
  return await routerSettings(ctx);
}
