import { keyId, readCache, writeCache } from "./harness-cache.js";
import { proxyRouteHeaders } from "./provider-proxy.js";

/**
 * Experiential Labs' models for the `explabs` route (ADR 27). `GET /v1/models` lists every model
 * the key can call, with its limits, prices, and reasoning levels; the public catalog
 * (`GET /api/models`, no key) adds names and input types. Both are cached in the Harness Home.
 */

export const ROUTE = "explabs";
export const ORIGIN = "https://api.experientiallabs.ai";
export const OPENAI_BASE = `${ORIGIN}/v1`;
export const KEY_REFS = ["EXPLABS_API_KEY"];
const USER_AGENT = "paseo-harness";
const FETCH_TIMEOUT_MS = 15_000;
/** The key's models change with its plan and the gateway's routes. */
const KEY_CATALOG_FRESH_MS = 15 * 60_000;
/** Names and input types change rarely, and the public catalog is several megabytes. */
const PUBLIC_CATALOG_FRESH_MS = 24 * 60 * 60_000;
const FORMAT = 1;

export interface ExplabsModel {
  id: string;
  name: string;
  contextWindow: number;
  maxOutputTokens?: number;
  input: Array<"text" | "image">;
  /** Experiential Labs' reasoning levels for the model, such as none, low, and high. */
  efforts: string[];
  reasoning: boolean;
  zdr: boolean;
  pricing?: { input: number; output: number; cacheRead: number; cacheWrite: number };
}

export interface ExplabsCatalog {
  format: number;
  /** Which key the catalog was read with. */
  key: string;
  fetchedAt: number;
  models: ExplabsModel[];
}

/** What the public catalog adds per model slug. */
export interface PublicModel {
  name?: string;
  input: Array<"text" | "image">;
  /** Whether the model answers in text, so it can serve a chat. */
  chat: boolean;
  efforts?: string[];
}

type Json = Record<string, unknown>;
const num = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

/** The public catalog by slug: display name, input types, and whether it answers in text. */
export function parsePublicCatalog(body: unknown): Record<string, PublicModel> {
  const entries = (body as { models?: unknown })?.models;
  if (!Array.isArray(entries)) throw new Error("Experiential Labs' public catalog has no models array");
  const out: Record<string, PublicModel> = {};
  for (const entry of entries as Json[]) {
    const model = (entry?.model ?? {}) as Json;
    const slug = model.slug;
    if (typeof slug !== "string" || slug === "") continue;
    const inputs = strings(model.input_modalities);
    const outputs = strings(model.output_modalities);
    const efforts = ((entry.providers as Json[] | undefined) ?? [])
      .map((provider) => strings((provider?.capabilities as Json | undefined)?.supported_reasoning_efforts))
      .find((list) => list.length > 0);
    out[slug] = {
      ...(typeof model.display_name === "string" && model.display_name !== "" ? { name: model.display_name } : {}),
      input: inputs.includes("image") ? ["text", "image"] : ["text"],
      chat: inputs.includes("text") && (outputs.length === 0 || outputs.includes("text")),
      ...(efforts ? { efforts } : {}),
    };
  }
  return out;
}

/** Models that are not chat backends, or are only served through the batch API. */
const NOT_CHAT = /(^|\/)(jev-latest|clef)$|-batch$/u;

/**
 * The key's models from `GET /v1/models`, completed by the public catalog. A `:free` variant
 * takes its base model's name and input types.
 */
export function parseKeyCatalog(body: unknown, publicModels: Readonly<Record<string, PublicModel>>, key: string, now = Date.now()): ExplabsCatalog {
  const data = (body as { data?: unknown })?.data;
  if (!Array.isArray(data)) throw new Error("Experiential Labs' model list has no data array");
  const models: ExplabsModel[] = [];
  for (const entry of data as Json[]) {
    const id = entry?.id;
    if (typeof id !== "string" || id === "" || NOT_CHAT.test(id)) continue;
    const slug = id.replace(/:(free|online|fast)$/u, "");
    const known = publicModels[slug] ?? publicModels[slug.split("/").at(-1) ?? slug];
    if (known && !known.chat) continue;
    const contextWindow = num(entry.context_window_tokens) ?? num(entry.context_length);
    if (contextWindow === undefined || contextWindow <= 0) continue;
    const efforts = strings(entry.supported_reasoning_efforts);
    const levels = efforts.length > 0 ? efforts : (known?.efforts ?? []);
    const usd = (field: string) => num(entry[`${field}_per_million_tokens_usd`]);
    const nano = (field: string) => {
      const value = num((entry.pricing as Json | undefined)?.[`${field}_nano_usd_per_million_tokens`]);
      return value === undefined ? undefined : value / 1e9;
    };
    const input = usd("input_cost") ?? nano("input");
    const policy = (entry.data_policy ?? {}) as Json;
    const suffix = id.endsWith(":free") ? " (free)" : id.endsWith(":fast") ? " (fast)" : id.endsWith(":online") ? " (online)" : "";
    models.push({
      id,
      name: `${known?.name ?? slug}${suffix}`,
      contextWindow,
      ...(num(entry.maximum_output_tokens) !== undefined ? { maxOutputTokens: num(entry.maximum_output_tokens)! } : {}),
      input: known?.input ?? ["text"],
      efforts: levels,
      reasoning: entry.supports_reasoning === true || levels.some((level) => level !== "none"),
      zdr: policy.zdr === true,
      ...(input !== undefined
        ? {
            pricing: {
              input,
              output: usd("output_cost") ?? nano("output") ?? 0,
              cacheRead: usd("cached_input_cost") ?? nano("cached_input") ?? 0,
              cacheWrite: usd("cache_write_cost") ?? nano("cache_write") ?? 0,
            },
          }
        : {}),
    });
  }
  return { format: FORMAT, key: keyId(key), fetchedAt: now, models };
}

async function fetchJson(url: string, key?: string): Promise<unknown> {
  const response = await fetch(url, {
    headers: {
      accept: "application/json",
      "user-agent": USER_AGENT,
      ...(key ? { authorization: `Bearer ${key}` } : {}),
      // Experiential Labs' proxy, if the user set one, carries these requests too (ADR 26).
      ...proxyRouteHeaders(ROUTE),
    },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) throw Object.assign(new Error(`${url} answered ${response.status}`), { status: response.status });
  return response.json();
}

async function loadPublicCatalog(log: (message: string) => void): Promise<Record<string, PublicModel>> {
  const cached = (await readCache("explabs-public.json")) as { format?: number; fetchedAt?: number; models?: Record<string, PublicModel> } | undefined;
  const usable = cached?.format === FORMAT && typeof cached.fetchedAt === "number" && cached.models ? cached : undefined;
  if (usable && Date.now() - usable.fetchedAt! < PUBLIC_CATALOG_FRESH_MS) return usable.models!;
  try {
    const models = parsePublicCatalog(await fetchJson(`${ORIGIN}/api/models?limit=1000`));
    await writeCache("explabs-public.json", { format: FORMAT, fetchedAt: Date.now(), models }).catch(() => undefined);
    return models;
  } catch (error) {
    log(`Experiential Labs' public catalog could not be read${usable ? "; using the cached copy" : ""}: ${error instanceof Error ? error.message : String(error)}`);
    return usable?.models ?? {};
  }
}

/**
 * The key's catalog: the cached copy while it is fresh, else read again. A failed read falls back
 * to the cached copy for the same key. Never throws.
 */
export async function loadExplabsCatalog(key: string, log: (message: string) => void, options: { fresh?: boolean } = {}): Promise<ExplabsCatalog | undefined> {
  if (process.env.PASEO_HARNESS_EXPLABS_CATALOG === "off") return undefined;
  const stored = (await readCache("explabs-catalog.json")) as ExplabsCatalog | undefined;
  const cached = stored?.format === FORMAT && stored.key === keyId(key) && Array.isArray(stored.models) ? stored : undefined;
  if (cached && !options.fresh && Date.now() - cached.fetchedAt < KEY_CATALOG_FRESH_MS) return cached;
  try {
    const [listed, publicModels] = await Promise.all([fetchJson(`${OPENAI_BASE}/models`, key), loadPublicCatalog(log)]);
    const catalog = parseKeyCatalog(listed, publicModels, key);
    await writeCache("explabs-catalog.json", catalog).catch(() => undefined);
    return catalog;
  } catch (error) {
    log(`Experiential Labs' model list could not be read${cached ? "; using the cached copy" : ""}: ${error instanceof Error ? error.message : String(error)}`);
    return cached;
  }
}
