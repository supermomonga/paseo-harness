import { keyId, readCache, writeCache } from "./harness-cache.js";
import { proxyRouteHeaders } from "./provider-proxy.js";

/**
 * Sakura AI Engine's chat models for the `sakura-ai-engine` route (ADR 39). The Inference API
 * lists the models an account may call at `GET /v1/models`, an endpoint absent from its OpenAPI
 * document; the manual gives each model's context window, output cap, vision and tool support, and
 * how to control reasoning. Both are combined here, with the manual's list as the offline fallback.
 */

export const ROUTE = "sakura-ai-engine";
export const ORIGIN = "https://api.ai.sakura.ad.jp";
export const OPENAI_BASE = `${ORIGIN}/v1`;
export const KEY_REFS = ["SAKURA_AI_ENGINE_API_KEY"];
const USER_AGENT = "paseo-harness";
const FETCH_TIMEOUT_MS = 15_000;
/** Preview models can be withdrawn or added; a session follows the list within an hour. */
const CATALOG_FRESH_MS = 60 * 60_000;
const FORMAT = 1;

/** One chat model the manual documents, as paseo-harness serves it. */
export interface SakuraModel {
  id: string;
  /** English display name, since the plugin is released globally (ADR 39). */
  name: string;
  contextWindow: number;
  maxOutputTokens: number;
  input: Array<"text" | "image">;
  reasoning: boolean;
  /**
   * The `reasoning_effort` values for pi-ai's low, medium and high levels; empty when the model
   * takes no `reasoning_effort` parameter at all.
   */
  efforts: string[];
  /** Whether `reasoning_effort: "none"` turns reasoning off. */
  canDisableReasoning: boolean;
}

/**
 * The Foundation Model Free Plan's chat models that support tool calls, from
 * https://manual.sakura.ad.jp/cloud/ai-engine/chat-models.html. Models without tool calls
 * (llm-jp-3.1-8x13b-instruct4, preview/Phi-4-mini-instruct-cpu, preview/Qwen3-0.6B-cpu,
 * preview/Qwen3-VL-30B-A3B-Instruct) cannot run an agent that always sends tools; paid-only
 * models such as WebLab-MedLLM-gpt-oss-120b and closed models are not on the free plan.
 */
export const KNOWN_MODELS: readonly SakuraModel[] = [
  {
    id: "gpt-oss-120b",
    name: "GPT-OSS 120B",
    contextWindow: 131_072,
    maxOutputTokens: 32_000,
    // Images sent to this model are ignored rather than rejected, so they are not declared.
    input: ["text"],
    reasoning: true,
    efforts: ["low", "medium", "high"],
    canDisableReasoning: false,
  },
  {
    id: "preview/gemma-4-31B-it",
    name: "Gemma 4 31B IT",
    contextWindow: 262_144,
    maxOutputTokens: 32_000,
    input: ["text", "image"],
    reasoning: true,
    efforts: ["low", "medium", "high"],
    // Reasoning is off by default and enabled by an effort; no effort value is needed to stay off.
    canDisableReasoning: false,
  },
  {
    id: "preview/Qwen3.6-35B-A3B",
    name: "Qwen3.6 35B-A3B",
    contextWindow: 262_144,
    maxOutputTokens: 32_000,
    input: ["text", "image"],
    reasoning: true,
    efforts: ["low", "medium", "high"],
    canDisableReasoning: true,
  },
  {
    id: "preview/Kimi-K2.7-Code",
    name: "Kimi K2.7 Code",
    contextWindow: 262_144,
    maxOutputTokens: 32_000,
    input: ["text", "image"],
    reasoning: true,
    // The model rejects or mishandles reasoning_effort; reasoning stays on.
    efforts: [],
    canDisableReasoning: false,
  },
  {
    id: "preview/GLM-5.3-Flash",
    name: "GLM-5.3 Flash",
    contextWindow: 1_048_575,
    maxOutputTokens: 32_000,
    input: ["text", "image"],
    reasoning: true,
    efforts: ["low", "medium", "high"],
    canDisableReasoning: false,
  },
  {
    id: "preview/DeepSeek-V4.1-Flash-1017",
    name: "DeepSeek V4.1 Flash 1017",
    contextWindow: 1_048_575,
    maxOutputTokens: 32_000,
    input: ["text", "image"],
    reasoning: true,
    efforts: ["low", "medium", "high"],
    canDisableReasoning: true,
  },
];

export interface SakuraCatalog {
  format: number;
  /** Which key the list was read with, hashed. */
  key: string;
  fetchedAt: number;
  /** The known models the key may call, in the manual's order. */
  ids: string[];
}

type Json = Record<string, unknown>;

/** Reads the IDs of the chat models an account may call from `GET /v1/models`. */
export function parseSakuraCatalog(body: unknown, key: string, now = Date.now()): SakuraCatalog {
  const data = (body as { data?: unknown })?.data;
  if (!Array.isArray(data)) throw new Error("Sakura AI Engine's model list has no data array");
  const available = new Set<string>();
  for (const entry of data as Json[]) {
    if (typeof entry?.id === "string" && entry.id !== "") available.add(entry.id);
  }
  return { format: FORMAT, key: keyId(key), fetchedAt: now, ids: KNOWN_MODELS.map((model) => model.id).filter((id) => available.has(id)) };
}

/** The models to serve: the key's available ones, or the documented free-plan ones without a list. */
export function availableModels(catalog: SakuraCatalog | undefined): readonly SakuraModel[] {
  if (catalog === undefined) return KNOWN_MODELS;
  const ids = new Set(catalog.ids);
  return KNOWN_MODELS.filter((model) => ids.has(model.id));
}

async function fetchJson(url: string, key: string): Promise<unknown> {
  const response = await fetch(url, {
    headers: {
      accept: "application/json",
      "user-agent": USER_AGENT,
      authorization: `Bearer ${key}`,
      // Sakura AI Engine's proxy, if the user set one, carries this request too (ADR 26).
      ...proxyRouteHeaders(ROUTE),
    },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) throw Object.assign(new Error(`${url} answered ${response.status}`), { status: response.status });
  return response.json();
}

/**
 * The key's model list: the cached copy while it is fresh, else read again. A failed read falls
 * back to the cached copy for the same key; never throws.
 */
export async function loadSakuraCatalog(key: string, log: (message: string) => void, options: { fresh?: boolean } = {}): Promise<SakuraCatalog | undefined> {
  if (process.env.PASEO_HARNESS_SAKURA_CATALOG === "off") return undefined;
  const stored = (await readCache("sakura-ai-engine-catalog.json")) as SakuraCatalog | undefined;
  const cached = stored?.format === FORMAT && stored.key === keyId(key) && Array.isArray(stored.ids) && typeof stored.fetchedAt === "number" ? stored : undefined;
  if (cached && !options.fresh && Date.now() - cached.fetchedAt < CATALOG_FRESH_MS) return cached;
  try {
    const catalog = parseSakuraCatalog(await fetchJson(`${OPENAI_BASE}/models`, key), key);
    await writeCache("sakura-ai-engine-catalog.json", catalog).catch(() => undefined);
    return catalog;
  } catch (error) {
    log(`Sakura AI Engine's model list could not be read${cached ? "; using the cached copy" : ""}: ${error instanceof Error ? error.message : String(error)}`);
    return cached;
  }
}
