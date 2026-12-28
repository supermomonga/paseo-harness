import type { Context } from "@deepseek-ai/cordis";
import type { RouteModels } from "../../provider/server/protocol.js";
import { fetchPlan, loadCatalog, loadPlan, planIncludes, planName, type PlanReading } from "./commandcode-catalog.js";
import { loadExplabsCatalog } from "./explabs-catalog.js";
import {
  availableModels as availableNexusModels,
  KEY_REFS as FIREWORKS_NEXUS_KEY_REFS,
  loadFireworksNexusCatalog,
} from "./fireworks-nexus-catalog.js";
import {
  availableModels as availableVibeModels,
  KEY_REFS as MISTRAL_VIBE_KEY_REFS,
  loadMistralVibeCatalog,
} from "./mistral-vibe-catalog.js";
import { providerKey, profileKey } from "./quota.js";
import { availableModels as availableRouterPlusPassModels } from "./routerplus-pass-catalog.js";
import { availableModels, KEY_REFS as SAKURA_KEY_REFS, loadSakuraCatalog } from "./sakura-catalog.js";
import { availableModels as availableTokenPassModels } from "./vercel-token-pass-catalog.js";

/**
 * Command Code's visible models with the key's plan, for the Models tab's model picker (ADR 20).
 * A key typed into the form is used for this request only; otherwise the stored key is.
 */
export async function commandCodeModels(ctx: Context, typedKey: string | undefined): Promise<RouteModels> {
  const log = (message: string) => ctx.logger.warn(`commandcode.models: ${message}`);
  const typed = typedKey?.trim() || undefined;
  const key = typed ?? (await providerKey(ctx, "commandcode"));
  const [catalog, plan] = await Promise.all([
    loadCatalog(log),
    key === undefined
      ? Promise.resolve<PlanReading | undefined>(undefined)
      : typed !== undefined
        ? fetchPlan(typed).catch(() => undefined)
        : loadPlan(key, log, { waitForStale: true }),
  ]);
  const planId = plan?.planId;
  return {
    ...(plan === undefined ? {} : { plan: plan.planId === null ? null : { id: plan.planId, label: planName(plan.planId) } }),
    catalog: catalog !== undefined,
    models: (catalog?.models ?? [])
      .filter((model) => !model.hidden)
      .map((model) => {
        const included = planIncludes(planId, model);
        return {
          id: model.id,
          name: model.name,
          zdr: model.zdr,
          included,
          ...(!included && typeof model.minimumPlan === "string" ? { needsPlan: planName(model.minimumPlan) } : {}),
        };
      }),
  };
}

/** Experiential Labs' models for the picker: every model the key may call (ADR 27). */
export async function explabsModels(ctx: Context, typedKey: string | undefined): Promise<RouteModels> {
  const log = (message: string) => ctx.logger.warn(`route.models: ${message}`);
  const typed = typedKey?.trim() || undefined;
  const key = typed ?? (await providerKey(ctx, "explabs"));
  const catalog = key === undefined ? undefined : await loadExplabsCatalog(key, log, { fresh: typed !== undefined });
  return {
    catalog: catalog !== undefined,
    models: (catalog?.models ?? []).map((model) => ({ id: model.id, name: model.name, zdr: model.zdr, included: true })),
  };
}

/**
 * Sakura AI Engine's documented tool-capable models, narrowed to what the key may call when its
 * model list can be read (ADR 39). Without a key or a list, the manual's free-plan models serve.
 */
export async function sakuraModels(ctx: Context, typedKey: string | undefined): Promise<RouteModels> {
  const log = (message: string) => ctx.logger.warn(`route.models: ${message}`);
  const typed = typedKey?.trim() || undefined;
  const key = typed ?? (await profileKey(ctx, "llm-sakura-ai-engine", [], SAKURA_KEY_REFS));
  const catalog = key === undefined ? undefined : await loadSakuraCatalog(key, log, { fresh: typed !== undefined });
  return {
    // The manual's list always exists, even when the key's own list could not be read.
    catalog: true,
    models: availableModels(catalog).map((model) => ({ id: model.id, name: model.name, zdr: true, included: true })),
  };
}

/**
 * Mistral Vibe's Vibe Code models for the picker (ADR 41); the catalog snapshot serves without a
 * key or when the catalog cannot be read.
 */
export async function mistralVibeModels(ctx: Context, typedKey: string | undefined): Promise<RouteModels> {
  const log = (message: string) => ctx.logger.warn(`route.models: ${message}`);
  const typed = typedKey?.trim() || undefined;
  const key = typed ?? (await profileKey(ctx, "llm-mistral-vibe", [], MISTRAL_VIBE_KEY_REFS));
  const catalog = key === undefined ? undefined : await loadMistralVibeCatalog(key, log, { fresh: typed !== undefined });
  return {
    catalog: true,
    models: availableVibeModels(catalog).map((model) => ({ id: model.id, name: model.name, zdr: true, included: true })),
  };
}

/**
 * Fireworks Nexus's models for the picker (ADR 54): Nexus Auto, plus the coding models the
 * account's plan allows choosing when the catalog could be read.
 */
export async function fireworksNexusModels(ctx: Context, typedKey: string | undefined): Promise<RouteModels> {
  const log = (message: string) => ctx.logger.warn(`route.models: ${message}`);
  const typed = typedKey?.trim() || undefined;
  const key = typed ?? (await profileKey(ctx, "llm-fireworks-nexus", [], FIREWORKS_NEXUS_KEY_REFS));
  const catalog = key === undefined ? undefined : await loadFireworksNexusCatalog(key, log, { fresh: typed !== undefined });
  return {
    catalog: catalog !== undefined,
    models: availableNexusModels(catalog).map((model) => ({ id: model.id, name: model.name, zdr: true, included: true })),
  };
}

/**
 * Vercel Token Pass's featured models for the picker (ADR 60). Vercel publishes the featured list
 * in its documentation rather than through an API, so the route serves this fixed list.
 */
export async function vercelTokenPassModels(): Promise<RouteModels> {
  return {
    catalog: true,
    models: availableTokenPassModels().map((model) => ({ id: model.id, name: model.name, zdr: true, included: true })),
  };
}

/**
 * RouterPlus Pass's model for the picker (ADR 61). RouterPlus publishes the Pass model in its
 * documentation rather than through an API, so the route serves this fixed list.
 */
export async function routerPlusPassModels(): Promise<RouteModels> {
  return {
    catalog: true,
    models: availableRouterPlusPassModels().map((model) => ({ id: model.id, name: model.name, zdr: true, included: true })),
  };
}
