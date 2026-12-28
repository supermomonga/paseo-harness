import type { Api, Model } from "@earendil-works/pi-ai";
import { THINKING_LEVELS } from "./pi-route.js";

/**
 * RouterPlus Pass's model for the `routerplus-pass` route (ADR 61). A Pass is a monthly allowance
 * for DeepSeek V4.1 Flash 1214 on RouterPlus's gateway; every API key of the organization uses
 * it. Requests go to RouterPlus's OpenAI-compatible Chat Completions endpoint. The Pass meters
 * usage at DeepSeek's peak list price: $0.30 input, $0.006 cached input, and $1.20 output per
 * million tokens.
 */

export const ROUTE = "routerplus-pass";
export const ORIGIN = "https://api.routerplus.com";
export const OPENAI_BASE = `${ORIGIN}/v1`;
export const KEY_REFS = ["ROUTERPLUS_PASS_API_KEY"];

/** One RouterPlus Pass model, as paseo-harness serves it. */
export interface RouterPlusPassModel {
  id: string;
  name: string;
  contextWindow: number;
  maxTokens: number;
  input: Array<"text" | "image">;
  /** The reasoning efforts the pass deployment accepts; `none` turns reasoning off. */
  efforts: string[];
  cost: Model<Api>["cost"];
}

const KNOWN_MODELS: readonly RouterPlusPassModel[] = [
  {
    id: "deepseek/deepseek-v4.1-flash-1214",
    name: "DeepSeek V4.1 Flash 1214",
    contextWindow: 1_048_576,
    // The Pass page gives the checkpoint's 393,216-token output cap; the gateway accepts up to
    // 943,718 and sets 163,840 when a request names none.
    maxTokens: 393_216,
    input: ["text", "image"],
    efforts: ["none", "low", "high", "max"],
    cost: { input: 0.3, output: 1.2, cacheRead: 0.006, cacheWrite: 0 },
  },
];

/** The models RouterPlus Pass covers, in RouterPlus's documented order. */
export const availableModels = (): readonly RouterPlusPassModel[] => KNOWN_MODELS;

/** pi-ai's thinking-level map for one RouterPlus Pass model. */
export function routerPlusPassThinkingLevelMap(entry: Pick<RouterPlusPassModel, "efforts">): Record<string, string | null> {
  const map: Record<string, string | null> = {};
  for (const level of THINKING_LEVELS) {
    if (level === "off") map.off = entry.efforts.includes("none") ? "none" : null;
    else map[level] = entry.efforts.includes(level) ? level : null;
  }
  return map;
}

/** The pi-ai model for one RouterPlus Pass model: Chat Completions at RouterPlus's `/v1`. */
export function routerPlusPassPiModel(entry: RouterPlusPassModel): Model<Api> {
  return {
    id: entry.id,
    name: entry.name,
    provider: ROUTE,
    input: [...entry.input],
    cost: entry.cost,
    contextWindow: entry.contextWindow,
    maxTokens: Math.min(entry.contextWindow, entry.maxTokens),
    reasoning: true,
    thinkingLevelMap: routerPlusPassThinkingLevelMap(entry),
    api: "openai-completions",
    baseUrl: OPENAI_BASE,
    compat: {
      supportsStore: false,
      supportsDeveloperRole: false,
      supportsReasoningEffort: true,
      maxTokensField: "max_tokens",
      supportsStrictMode: false,
    },
  } as Model<Api>;
}
