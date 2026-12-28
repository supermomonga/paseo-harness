import type { Context } from "@deepseek-ai/cordis";
import {
  CONTEXT_WINDOW_EXCEEDED_CODE,
  type FinishReason,
  type GenerateOptions,
  type StreamChunk,
  type TokenUsage,
} from "@deepseek-ai/dsh-llm";

/**
 * dsh's pi-ai adapter hands pi-ai a history whose assistant messages carry empty usage, so
 * pi-ai estimates the whole context from characters (3.5 chars per token). When that estimate
 * nears the context window, pi-ai silently lowers max_tokens, down to 1 token; the provider
 * then answers with a max-tokens finish that dsh does not know was a context cut. This guard
 * recognizes that silent clamp and reports the provider-style context overflow, so dsh's
 * compaction recovery can summarize (and retry) instead of ending every turn on one token.
 */

/** Only contexts this full can plausibly have been clamped by pi-ai's character estimate. */
const NEAR_WINDOW_RATIO = 0.7;
/** An output at least this share of the requested cap is a genuine cap hit, not a silent clamp. */
const GENUINE_CAP_RATIO = 0.9;
/** With no known cap, only a tiny share of the remaining room looks like a silent clamp. */
const UNKNOWN_CAP_ROOM_RATIO = 0.1;

export interface SilentClampInput {
  readonly purpose?: string;
  readonly requestedMaxTokens?: number;
  readonly contextWindow?: number;
  readonly usage?: TokenUsage;
  readonly reason: FinishReason;
}

export interface SilentClamp {
  readonly contextWindow: number;
  readonly promptTokens: number;
  readonly outputTokens: number;
  readonly requestedMaxTokens?: number;
}

function usageTotal(usage: TokenUsage): number {
  return usage.totalTokens ?? usage.inputTokens + usage.outputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0);
}

/** Whether a max-tokens finish came from pi-ai's silent context clamp rather than a real output cap. */
export function silentOutputClamp(input: SilentClampInput): SilentClamp | undefined {
  const { reason, usage, contextWindow, requestedMaxTokens, purpose } = input;
  if (reason.kind !== "max-tokens") return undefined;
  // dsh annotates the cap when its own fitOutputCap lowered it; the compaction plugin already
  // retries those turns. A compaction summary with a tiny output still needs another omission.
  if (reason.maxTokens !== undefined && purpose !== "compaction") return undefined;
  if (usage === undefined || contextWindow === undefined || !Number.isFinite(contextWindow) || contextWindow <= 0) return undefined;
  const outputTokens = usage.outputTokens;
  if (!Number.isFinite(outputTokens) || outputTokens < 0) return undefined;
  const promptTokens = usageTotal(usage) - outputTokens;
  if (!Number.isFinite(promptTokens) || promptTokens < contextWindow * NEAR_WINDOW_RATIO) return undefined;
  if (requestedMaxTokens !== undefined && requestedMaxTokens > 0) {
    if (outputTokens >= requestedMaxTokens * GENUINE_CAP_RATIO) return undefined;
  } else {
    const room = Math.max(0, contextWindow - promptTokens);
    if (room > 0 && outputTokens >= room * UNKNOWN_CAP_ROOM_RATIO) return undefined;
  }
  const remaining = contextWindow - promptTokens;
  if (remaining > 0 && outputTokens >= remaining) return undefined;
  return {
    contextWindow,
    promptTokens,
    outputTokens,
    ...(requestedMaxTokens === undefined ? {} : { requestedMaxTokens }),
  };
}

/**
 * Wraps one `llm/stream` waterfall step. Content and usage chunks pass through unchanged; only
 * a max-tokens finish that looks like pi-ai's silent clamp becomes a context-overflow error.
 */
export async function* contextOverflowStream(
  ctx: Context,
  options: GenerateOptions,
  next: () => AsyncIterable<StreamChunk>,
): AsyncGenerator<StreamChunk> {
  const purpose = options.purpose === undefined ? undefined : String(options.purpose);
  // Only conversation turns and compaction summaries have a recovery path for context overflow.
  // Auxiliary one-shots (memory extraction, session titles, translations) keep their own handling.
  if (purpose !== undefined && purpose !== "compaction") {
    yield* next();
    return;
  }
  let usage: TokenUsage | undefined;
  for await (const chunk of next()) {
    if (chunk.type === "usage") {
      usage = chunk.usage;
      yield chunk;
      continue;
    }
    if (chunk.type !== "finish") {
      yield chunk;
      continue;
    }
    if (chunk.reason.kind !== "max-tokens" || (chunk.reason.maxTokens !== undefined && purpose !== "compaction")) {
      yield chunk;
      return;
    }
    const info = await ctx.llm.resolveModelInfo(options.provider, options.model, options.signal).catch(() => undefined);
    const clamp = silentOutputClamp({
      ...(purpose === undefined ? {} : { purpose }),
      ...(options.maxTokens !== undefined
        ? { requestedMaxTokens: options.maxTokens }
        : info?.defaultMaxTokens !== undefined
          ? { requestedMaxTokens: info.defaultMaxTokens }
          : {}),
      ...(info?.context?.contextWindow === undefined ? {} : { contextWindow: info.context.contextWindow }),
      ...(usage === undefined ? {} : { usage }),
      reason: chunk.reason,
    });
    if (clamp === undefined) {
      yield chunk;
      return;
    }
    const cap = clamp.requestedMaxTokens === undefined ? "" : `, cap ${clamp.requestedMaxTokens}`;
    const detail = `model output was clamped to ${clamp.outputTokens} tokens near the ${clamp.contextWindow}-token context window (prompt ${clamp.promptTokens}${cap})`;
    ctx.logger.warn(`paseo-harness: treating ${options.provider}/${options.model} max-tokens as context overflow: ${detail}`);
    yield {
      type: "finish",
      reason: {
        kind: "error",
        failure: {
          message: `The model stopped at its output cap while the context was near its window: ${detail}.`,
          code: CONTEXT_WINDOW_EXCEEDED_CODE,
        },
      },
    };
    return;
  }
}
