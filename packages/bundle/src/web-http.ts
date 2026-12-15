import { WebError } from "@deepseek-ai/dsh-web";
import packageJson from "../package.json" with { type: "json" };

/**
 * HTTP for the Bundle's Web providers (ADR 33). Every request names the Bundle, never another
 * product, and errors say whether the vendor reported a limit and until when, which the walk
 * uses to pass the Web provider over (ADR 32).
 */

export const USER_AGENT = `paseo-harness/${packageJson.version}`;

/** The largest response body read, so a misbehaving vendor cannot exhaust memory. */
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;

/** The longest page text kept; dsh's tool shows at most 200,000 characters. */
export const MAX_PAGE_CHARS = 200_000;

/** A Web provider's failure, with what it says about limits. */
export class WebProviderError extends WebError {
  /** True when the vendor reported a rate limit, a used-up allowance, or no credit. */
  readonly limited: boolean;
  /** When the vendor said it may be tried again. */
  readonly retryAt?: number;
  readonly status?: number;

  constructor(message: string, options: { code?: string; status?: number; limited?: boolean; retryAt?: number; cause?: unknown } = {}) {
    super(message, options.code ?? (options.limited ? "WEB_PROVIDER_RATE_LIMITED" : "WEB_PROVIDER_ERROR"), options.cause === undefined ? undefined : { cause: options.cause });
    this.limited = options.limited ?? false;
    if (options.retryAt !== undefined) this.retryAt = options.retryAt;
    if (options.status !== undefined) this.status = options.status;
  }
}

/** The next midnight UTC, when daily allowances such as TinyFish's reset. */
export function nextUtcMidnight(now: number): number {
  const date = new Date(now);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1);
}

/**
 * When a vendor says to try again: `Retry-After` (seconds or an HTTP date), else a rate-limit
 * reset header given as epoch seconds or milliseconds, seconds from now, or an ISO date. A reset
 * header listing several windows, as Brave's does, is read by its first.
 */
export function retryAtFrom(headers: Headers, now: number): number | undefined {
  const after = headers.get("retry-after")?.trim();
  if (after) {
    if (/^\d+(\.\d+)?$/u.test(after)) return now + Number(after) * 1000;
    const date = Date.parse(after);
    if (!Number.isNaN(date)) return date;
  }
  const reset = (headers.get("x-ratelimit-reset") ?? headers.get("ratelimit-reset"))?.split(",")[0]?.trim();
  if (!reset) return undefined;
  if (/^\d+(\.\d+)?$/u.test(reset)) {
    const value = Number(reset);
    if (value > 1e12) return value; // epoch milliseconds
    if (value > 1e9) return value * 1000; // epoch seconds
    return now + value * 1000; // seconds from now
  }
  const date = Date.parse(reset);
  return Number.isNaN(date) ? undefined : date;
}

/** Reads a response body, refusing one larger than the cap. */
export async function readText(response: Response, vendor: string): Promise<string> {
  const declared = Number(response.headers.get("content-length") ?? "NaN");
  if (declared > MAX_RESPONSE_BYTES) {
    await response.body?.cancel().catch(() => {});
    throw new WebProviderError(`${vendor} sent ${declared} bytes, more than the ${MAX_RESPONSE_BYTES} accepted`);
  }
  if (response.body === null) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_RESPONSE_BYTES) {
      await reader.cancel().catch(() => {});
      throw new WebProviderError(`${vendor} sent more than the ${MAX_RESPONSE_BYTES} bytes accepted`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** The most specific message a vendor's error body offers, shortened. */
export function errorText(body: unknown, raw: string): string {
  const record = (body ?? {}) as Record<string, unknown>;
  const nested = (record.error ?? {}) as Record<string, unknown>;
  const detail = (record.detail ?? {}) as Record<string, unknown>;
  const candidates = [nested.message, nested.detail, record.message, record.detail, detail.error, record.error, record.readableMessage, raw];
  const text = candidates.find((candidate): candidate is string => typeof candidate === "string" && candidate.trim() !== "") ?? "";
  const flat = text.replace(/\s+/gu, " ").trim();
  return flat.length > 160 ? `${flat.slice(0, 159)}…` : flat;
}

export interface HttpOptions {
  /** The vendor's name in messages. */
  readonly vendor: string;
  readonly method?: "GET" | "POST";
  readonly headers?: Record<string, string>;
  /** Sent as JSON. */
  readonly json?: unknown;
  readonly signal: AbortSignal;
  /** When a limit the vendor reports in its body lifts; undefined leaves it to the headers. */
  readonly retryAt?: (status: number, body: unknown, now: number, headers: Headers) => number | undefined;
  /**
   * Whether a refusal is a limit on the whole Web provider, which passes it over for a while;
   * undefined keeps the default (429 and 402). A vendor's limit on one site is not.
   */
  readonly limited?: (status: number, body: unknown) => boolean | undefined;
  readonly now?: () => number;
}

export interface HttpAnswer {
  readonly status: number;
  readonly headers: Headers;
  readonly text: string;
  /** The body parsed as JSON, or undefined when it is not JSON. */
  readonly body: unknown;
}

/**
 * One request. A 2xx answer is returned; any other status throws a {@link WebProviderError},
 * limited for 429 and 402, with the vendor's message.
 */
export async function request(url: string, options: HttpOptions): Promise<HttpAnswer> {
  const now = options.now ?? Date.now;
  let response: Response;
  try {
    response = await fetch(url, {
      method: options.method ?? (options.json === undefined ? "GET" : "POST"),
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "application/json",
        ...(options.json === undefined ? {} : { "Content-Type": "application/json" }),
        ...options.headers,
      },
      ...(options.json === undefined ? {} : { body: JSON.stringify(options.json) }),
      signal: options.signal,
      redirect: "follow",
    });
  } catch (error) {
    if (options.signal.aborted) throw error;
    const cause = (error as { cause?: { code?: string; message?: string } }).cause;
    throw new WebProviderError(`${options.vendor} could not be reached: ${cause?.code ?? cause?.message ?? (error as Error).message}`, { code: "WEB_FETCH_NETWORK_ERROR", cause: error });
  }
  const text = await readText(response, options.vendor);
  const body = parseJson(text);
  if (response.ok) return { status: response.status, headers: response.headers, text, body };
  const status = response.status;
  const limited = options.limited?.(status, body) ?? (status === 429 || status === 402);
  const retryAt = limited ? (options.retryAt?.(status, body, now(), response.headers) ?? retryAtFrom(response.headers, now())) : undefined;
  const detail = errorText(body, text);
  const meaning = status === 401 || status === 403 ? "the API key or the request was refused" : status === 402 ? "no credit left" : status === 429 ? "rate limited" : undefined;
  throw new WebProviderError(`${options.vendor}: HTTP ${status}${meaning ? `, ${meaning}` : ""}${detail ? `: ${detail}` : ""}`, {
    status,
    limited,
    ...(retryAt !== undefined ? { retryAt } : {}),
  });
}

/** A body field as an object, or an empty one. */
export const record = (value: unknown): Record<string, unknown> => (value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
/** A body field as an array, or an empty one. */
export const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
/** A body field as a non-empty string, or undefined. */
export const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value : undefined);

/** The JSON-RPC message an MCP server answered with, from plain JSON or from SSE `data:` lines. */
export function mcpMessage(raw: string): Record<string, unknown> | undefined {
  const direct = parseJson(raw);
  if (direct !== undefined) return record(direct);
  const messages = raw
    .split(/\r?\n/u)
    .filter((line) => line.startsWith("data:"))
    .map((line) => record(parseJson(line.slice(5).trim())));
  return messages.reverse().find((message) => "result" in message || "error" in message);
}

export interface McpToolResult {
  /** The text blocks joined. */
  readonly text: string;
  readonly structured?: unknown;
  readonly isError: boolean;
}

/**
 * Calls one tool of a hosted MCP server in a single stateless request, as Exa's and Parallel's
 * keyless servers allow (no `initialize`).
 */
export async function callMcpTool(endpoint: string, tool: string, args: Record<string, unknown>, options: Omit<HttpOptions, "json" | "method">): Promise<McpToolResult> {
  const answer = await request(endpoint, {
    ...options,
    headers: { Accept: "application/json, text/event-stream", ...options.headers },
    json: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } },
  });
  const message = mcpMessage(answer.text);
  if (message === undefined) throw new WebProviderError(`${options.vendor} sent an answer that is not an MCP message`);
  if ("error" in message) {
    const error = record(message.error);
    const detail = text(error.message) ?? "unknown error";
    throw new WebProviderError(`${options.vendor}: ${detail}`, { limited: /\b429\b|rate.?limit|too many/iu.test(detail) });
  }
  const result = record(message.result);
  const joined = list(result.content)
    .map((block) => text(record(block).text) ?? "")
    .filter((block) => block !== "")
    .join("\n\n");
  return { text: joined, ...(result.structuredContent !== undefined ? { structured: result.structuredContent } : {}), isError: result.isError === true };
}

/** Page text cut to the size dsh's tool shows, and whether it was cut. */
export function capPage(content: string): { content: string; truncated: boolean } {
  return content.length > MAX_PAGE_CHARS ? { content: content.slice(0, MAX_PAGE_CHARS), truncated: true } : { content, truncated: false };
}
