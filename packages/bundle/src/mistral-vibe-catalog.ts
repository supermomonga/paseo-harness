import { keyId, readCache, writeCache } from "./harness-cache.js";
import { proxyRouteHeaders } from "./provider-proxy.js";

/**
 * Mistral Vibe's models for the `mistral-vibe` route (ADR 41). The Vibe Code catalog at
 * `GET /v1/model-catalog?surface=vibe-code` lists the models that surface offers, with their
 * labels, context windows, vision support, and reasoning levels. Requests to this route carry the
 * Vibe metadata header, so Mistral bills them to the plan's Vibe monthly budget rather than its
 * API monthly budget.
 */

export const ROUTE = "mistral-vibe";
export const ORIGIN = "https://api.mistral.ai";
export const OPENAI_BASE = `${ORIGIN}/v1`;
export const KEY_REFS = ["MISTRAL_VIBE_API_KEY"];
/** The metadata that tells Mistral a request belongs to Vibe and spends the Vibe budget. */
export const VIBE_HEADERS = {
  "x-metadata": JSON.stringify({ call_source: "vibe_code", call_type: "main_call" }),
} as const;
const USER_AGENT = "paseo-harness";
const FETCH_TIMEOUT_MS = 15_000;
const CATALOG_FRESH_MS = 60 * 60_000;
const FORMAT = 1;

/** One Vibe Code catalog model, as paseo-harness serves it. */
export interface MistralVibeModel {
  id: string;
  name: string;
  contextWindow: number;
  input: Array<"text" | "image">;
  /** The reasoning efforts the catalog offers, such as none, low, high, and max. */
  efforts: string[];
  reasoning: boolean;
}

/** The Vibe Code catalog as read on 2026-12-19, serving without a key or a readable catalog. */
export const KNOWN_MODELS: readonly MistralVibeModel[] = [
  {
    id: "mistral-large-4-0",
    name: "Mistral Large 4",
    contextWindow: 1_048_576,
    input: ["text", "image"],
    efforts: ["low", "medium", "high"],
    reasoning: true,
  },
  {
    id: "mistral-5-0-flash",
    name: "Mistral 5 Flash (Preview)",
    contextWindow: 1_048_576,
    input: ["text", "image"],
    efforts: ["low", "high", "max"],
    reasoning: true,
  },
  {
    id: "mistral-5-0-nano",
    name: "Mistral 5 Nano (Preview)",
    contextWindow: 1_048_576,
    input: ["text", "image"],
    efforts: ["low", "high", "max"],
    reasoning: true,
  },
  {
    id: "mistral-medium-latest",
    name: "Mistral Medium 3.5",
    contextWindow: 262_144,
    input: ["text", "image"],
    efforts: ["none", "high"],
    reasoning: true,
  },
  {
    id: "zai-glm-5-3",
    name: "GLM 5.3 (Mistral Hosted)",
    contextWindow: 1_048_576,
    input: ["text"],
    efforts: ["low", "high", "max"],
    reasoning: true,
  },
  {
    id: "zai-glm-5-3-flash",
    name: "GLM 5.3 Flash (Mistral Hosted)",
    contextWindow: 1_048_576,
    input: ["text", "image"],
    efforts: ["low", "high", "max"],
    reasoning: true,
  },
  {
    id: "zai-glm-5-3-flash-vibe-free",
    name: "GLM 5.3 Flash (Mistral Hosted)",
    contextWindow: 262_144,
    input: ["text", "image"],
    efforts: ["low", "high", "max"],
    reasoning: true,
  },
  {
    id: "deepseek-v4-1-flash-1017",
    name: "DeepSeek V4.1 Flash (Mistral Hosted)",
    contextWindow: 1_048_576,
    input: ["text", "image"],
    efforts: ["none", "low", "high", "max"],
    reasoning: true,
  },
];

export interface MistralVibeCatalog {
  format: number;
  /** Which key the catalog was read with, hashed. */
  key: string;
  fetchedAt: number;
  models: MistralVibeModel[];
}

type Json = Record<string, unknown>;
const num = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

/**
 * Reads the Vibe Code catalog: chat models that support tool calls, in the catalog's order, with
 * their labels, context windows, vision support, and reasoning levels.
 */
export function parseMistralVibeCatalog(body: unknown, key: string, now = Date.now()): MistralVibeCatalog {
  const entries = (body as { models?: unknown })?.models;
  if (!Array.isArray(entries)) throw new Error("Mistral Vibe's model catalog has no models array");
  const models: MistralVibeModel[] = [];
  for (const raw of entries as Json[]) {
    const id = raw?.id;
    const contextWindow = num(raw?.max_context_length);
    const capabilities = (raw?.capabilities ?? {}) as Json;
    if (typeof id !== "string" || id === "" || contextWindow === undefined || contextWindow <= 0) continue;
    // The coding agent always sends tools, so a model without them cannot serve a turn.
    if (capabilities.completion_chat !== true || capabilities.function_calling !== true) continue;
    const parameters = (raw?.parameters ?? {}) as Json;
    const efforts = [...new Set(strings(parameters.reasoning))];
    models.push({
      id,
      name: typeof raw.label === "string" && raw.label !== "" ? raw.label : id,
      contextWindow,
      input: capabilities.vision === true ? ["text", "image"] : ["text"],
      efforts,
      reasoning: efforts.some((level) => level !== "none"),
    });
  }
  return { format: FORMAT, key: keyId(key), fetchedAt: now, models };
}

/** The models to serve: the key's catalog, or the snapshot without a key or a readable catalog. */
export function availableModels(catalog: MistralVibeCatalog | undefined): readonly MistralVibeModel[] {
  return catalog === undefined ? KNOWN_MODELS : catalog.models;
}

async function fetchJson(url: string, key: string): Promise<unknown> {
  const response = await fetch(url, {
    headers: {
      accept: "application/json",
      "user-agent": USER_AGENT,
      authorization: `Bearer ${key}`,
      // Mistral Vibe's proxy, if the user set one, carries this request too (ADR 26).
      ...proxyRouteHeaders(ROUTE),
    },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) throw Object.assign(new Error(`${url} answered ${response.status}`), { status: response.status });
  return response.json();
}

/**
 * The Vibe Code catalog: the cached copy while it is fresh, else read again. A failed read falls
 * back to the cached copy for the same key; never throws.
 */
export async function loadMistralVibeCatalog(key: string, log: (message: string) => void, options: { fresh?: boolean } = {}): Promise<MistralVibeCatalog | undefined> {
  if (process.env.PASEO_HARNESS_MISTRAL_VIBE_CATALOG === "off") return undefined;
  const stored = (await readCache("mistral-vibe-catalog.json")) as MistralVibeCatalog | undefined;
  const cached = stored?.format === FORMAT && stored.key === keyId(key) && Array.isArray(stored.models) && typeof stored.fetchedAt === "number" ? stored : undefined;
  if (cached && !options.fresh && Date.now() - cached.fetchedAt < CATALOG_FRESH_MS) return cached;
  try {
    const catalog = parseMistralVibeCatalog(await fetchJson(`${OPENAI_BASE}/model-catalog?surface=vibe-code`, key), key);
    await writeCache("mistral-vibe-catalog.json", catalog).catch(() => undefined);
    return catalog;
  } catch (error) {
    log(`Mistral Vibe's model catalog could not be read${cached ? "; using the cached copy" : ""}: ${error instanceof Error ? error.message : String(error)}`);
    return cached;
  }
}
