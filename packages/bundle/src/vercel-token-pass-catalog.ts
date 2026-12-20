import type { Api, Model } from "@earendil-works/pi-ai";
import { VERCEL_AI_GATEWAY_MODELS } from "@earendil-works/pi-ai/providers/vercel-ai-gateway.models";
import { THINKING_LEVELS } from "./pi-route.js";

/**
 * Vercel Token Pass's featured models for the `vercel-token-pass` route (ADR 60). Token Pass is
 * an AI Gateway subscription whose featured list Vercel publishes in its documentation, not
 * through an API, so this list is maintained from
 * https://vercel.com/docs/ai-gateway/token-pass. Requests use AI Gateway's Anthropic Messages API
 * at the gateway origin, like dsh's built-in `vercel-ai-gateway` provider.
 */

export const ROUTE = "vercel-token-pass";
export const ORIGIN = "https://ai-gateway.vercel.sh";
export const KEY_REFS = ["VERCEL_TOKEN_PASS_API_KEY"];

/** One Token Pass model, as paseo-harness serves it. */
export interface VercelTokenPassModel {
  id: string;
  name: string;
  contextWindow: number;
  maxTokens: number;
  input: Array<"text" | "image">;
  /** The reasoning efforts Vercel's catalog offers; `none` turns reasoning off. */
  efforts: string[];
  /** Used when pi-ai's installed catalog has no entry for this model. */
  cost?: Model<Api>["cost"];
}

const KNOWN_MODELS: readonly VercelTokenPassModel[] = [
  {
    id: "moonshotai/kimi-k3",
    name: "Kimi K3",
    contextWindow: 1_000_000,
    maxTokens: 131_072,
    input: ["text", "image"],
    efforts: ["low", "high", "max"],
  },
  {
    id: "moonshotai/kimi-k3.1-pro",
    name: "Kimi K3.1 Pro",
    contextWindow: 1_000_000,
    maxTokens: 262_144,
    input: ["text", "image"],
    efforts: ["low", "high", "max"],
  },
  {
    id: "zai/glm-5.3",
    name: "GLM 5.3",
    contextWindow: 1_000_000,
    maxTokens: 1_000_000,
    input: ["text"],
    efforts: ["low", "high", "max"],
  },
  {
    id: "zai/glm-5.3-flash",
    name: "GLM 5.3 Flash",
    contextWindow: 1_000_000,
    maxTokens: 131_000,
    input: ["text", "image"],
    efforts: ["low", "high", "max"],
  },
  {
    id: "deepseek/deepseek-v4.1-flash",
    name: "DeepSeek V4.1 Flash",
    contextWindow: 1_048_576,
    maxTokens: 32_768,
    input: ["text", "image"],
    efforts: ["none", "low", "high", "max"],
  },
  {
    id: "deepseek/deepseek-v4.1-flash-1017",
    name: "DeepSeek V4.1 Flash 1017",
    contextWindow: 1_048_576,
    maxTokens: 262_144,
    input: ["text", "image"],
    efforts: ["none", "low", "high", "max"],
  },
  {
    id: "deepseek/deepseek-v4.1-flash-1214",
    name: "DeepSeek V4.1 Flash 1214",
    contextWindow: 1_048_576,
    maxTokens: 262_144,
    input: ["text", "image"],
    efforts: ["none", "low", "high", "max"],
    cost: { input: 0.25, output: 1, cacheRead: 0.005, cacheWrite: 0 },
  },
  {
    id: "amazon/ergo-1.0",
    name: "Amazon Ergo 1.0",
    contextWindow: 1_048_576,
    maxTokens: 131_072,
    input: ["text"],
    efforts: ["low", "medium", "high", "xhigh", "max"],
  },
];

const PI_MODELS = VERCEL_AI_GATEWAY_MODELS as unknown as Record<string, Model<Api>>;
const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

/** The featured models, in Vercel's documented order. */
export const availableModels = (): readonly VercelTokenPassModel[] => KNOWN_MODELS;

/** pi-ai's thinking-level map for one Token Pass model. */
export function vercelTokenPassThinkingLevelMap(entry: Pick<VercelTokenPassModel, "efforts">): Record<string, string | null> {
  const map: Record<string, string | null> = {};
  for (const level of THINKING_LEVELS) {
    if (level === "off") map.off = entry.efforts.includes("none") ? "none" : null;
    else map[level] = entry.efforts.includes(level) ? level : null;
  }
  return map;
}

/** The pi-ai model for one Vercel Token Pass model. */
export function vercelTokenPassPiModel(entry: VercelTokenPassModel): Model<Api> {
  const known = PI_MODELS[entry.id];
  const base =
    known === undefined
      ? {
          id: entry.id,
          name: entry.name,
          provider: ROUTE,
          api: "anthropic-messages",
          baseUrl: ORIGIN,
          compat: { allowEmptySignature: true },
        }
      : {
          ...known,
          provider: ROUTE,
        };
  return {
    ...base,
    id: entry.id,
    name: entry.name || base.name,
    provider: ROUTE,
    input: [...entry.input],
    cost: entry.cost ?? known?.cost ?? ZERO_COST,
    contextWindow: entry.contextWindow,
    maxTokens: Math.min(entry.contextWindow, entry.maxTokens),
    reasoning: true,
    thinkingLevelMap: vercelTokenPassThinkingLevelMap(entry),
    api: "anthropic-messages",
    baseUrl: ORIGIN,
  } as Model<Api>;
}
