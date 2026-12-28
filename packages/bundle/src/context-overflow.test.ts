import { describe, expect, test } from "bun:test";
import type { Context } from "@deepseek-ai/cordis";
import type { FinishReason, GenerateOptions, StreamChunk, TokenUsage } from "@deepseek-ai/dsh-llm";
import { contextOverflowStream, silentOutputClamp } from "./context-overflow.js";

const usage = (prompt: number, output: number): TokenUsage => ({ inputTokens: prompt, outputTokens: output, totalTokens: prompt + output });
const finish = (reason: FinishReason): StreamChunk => ({ type: "finish", reason });
const finishOf = (chunks: StreamChunk[]) => chunks.find((chunk) => chunk.type === "finish") as Extract<StreamChunk, { type: "finish" }>;

function fakeCtx(contextWindow: number, defaultMaxTokens?: number) {
  const warnings: string[] = [];
  const ctx = {
    llm: {
      resolveModelInfo: async () => ({
        provider: "p",
        id: "m",
        name: "M",
        context: { contextWindow },
        ...(defaultMaxTokens === undefined ? {} : { defaultMaxTokens }),
      }),
    },
    logger: { warn: (message: string) => warnings.push(message) },
  };
  return { ctx: ctx as unknown as Context, warnings };
}

const request = (patch: Partial<GenerateOptions> = {}): GenerateOptions =>
  ({ provider: "p", model: "m", messages: [], ...patch }) as GenerateOptions;

async function collect(ctx: Context, options: GenerateOptions, chunks: StreamChunk[]): Promise<StreamChunk[]> {
  const out: StreamChunk[] = [];
  for await (const chunk of contextOverflowStream(ctx, options, async function* () {
    yield* chunks;
  }))
    out.push(chunk);
  return out;
}

describe("silent pi-ai output clamps", () => {
  test("reports a one-token cut near the context window as a context overflow", async () => {
    const { ctx, warnings } = fakeCtx(1_048_576, 384_000);
    const chunks = await collect(ctx, request({ maxTokens: 384_000 }), [
      { type: "usage", usage: usage(919_973, 1) },
      finish({ kind: "max-tokens" }),
    ]);
    expect(finishOf(chunks).reason).toMatchObject({ kind: "error", failure: { code: "CONTEXT_WINDOW_EXCEEDED" } });
    expect(warnings).toHaveLength(1);
  });

  test("reports the earlier cuts as well: 9,650 tokens with 129k of the window left", async () => {
    const { ctx } = fakeCtx(1_048_576, 384_000);
    const chunks = await collect(ctx, request({ maxTokens: 384_000 }), [
      { type: "usage", usage: usage(909_799, 9_650) },
      finish({ kind: "max-tokens" }),
    ]);
    expect(finishOf(chunks).reason).toMatchObject({ kind: "error", failure: { code: "CONTEXT_WINDOW_EXCEEDED" } });
  });

  test("keeps a genuine output cap at the model's maxTokens", async () => {
    const { ctx } = fakeCtx(1_048_576, 32_768);
    const chunks = await collect(ctx, request({ maxTokens: 32_768 }), [
      { type: "usage", usage: usage(800_000, 32_768) },
      finish({ kind: "max-tokens" }),
    ]);
    expect(finishOf(chunks).reason).toEqual({ kind: "max-tokens" });
  });

  test("keeps a max-tokens finish away from the context window", async () => {
    const { ctx } = fakeCtx(1_048_576, 384_000);
    const chunks = await collect(ctx, request({ maxTokens: 384_000 }), [
      { type: "usage", usage: usage(100_000, 5_000) },
      finish({ kind: "max-tokens" }),
    ]);
    expect(finishOf(chunks).reason).toEqual({ kind: "max-tokens" });
  });

  test("leaves a cap dsh already annotated for the compaction plugin's own retry", async () => {
    const { ctx } = fakeCtx(1_048_576, 384_000);
    const chunks = await collect(ctx, request({ maxTokens: 384_000 }), [
      { type: "usage", usage: usage(919_973, 1) },
      finish({ kind: "max-tokens", maxTokens: 113_000 }),
    ]);
    expect(finishOf(chunks).reason).toEqual({ kind: "max-tokens", maxTokens: 113_000 });
  });

  test("lets a compaction summary with a tiny output omit older input and retry", async () => {
    const { ctx } = fakeCtx(1_048_576, 384_000);
    const chunks = await collect(ctx, request({ maxTokens: 32_768, purpose: "compaction" as never }), [
      { type: "usage", usage: usage(919_973, 1) },
      finish({ kind: "max-tokens", maxTokens: 32_768 }),
    ]);
    expect(finishOf(chunks).reason).toMatchObject({ kind: "error", failure: { code: "CONTEXT_WINDOW_EXCEEDED" } });
  });

  test("leaves auxiliary one-shots such as memory extraction to their own max-tokens handling", async () => {
    const { ctx } = fakeCtx(1_048_576, 384_000);
    const chunks = await collect(ctx, request({ maxTokens: 2_048, purpose: "paseo-memory-extraction" as never }), [
      { type: "usage", usage: usage(919_973, 1) },
      finish({ kind: "max-tokens" }),
    ]);
    expect(finishOf(chunks).reason).toEqual({ kind: "max-tokens" });
  });

  test("uses the remaining room when the model cap is unknown", () => {
    expect(
      silentOutputClamp({
        contextWindow: 1_048_576,
        usage: usage(919_973, 1),
        reason: { kind: "max-tokens" },
      }),
    ).toBeDefined();
    expect(
      silentOutputClamp({
        contextWindow: 1_048_576,
        usage: usage(800_000, 32_768),
        reason: { kind: "max-tokens" },
      }),
    ).toBeUndefined();
  });

  test("passes other finishes and streams without usage through", async () => {
    const { ctx } = fakeCtx(1_048_576, 384_000);
    const stopped = await collect(ctx, request(), [{ type: "text-delta", index: 0, text: "hi" }, finish({ kind: "stop" })]);
    expect(finishOf(stopped).reason).toEqual({ kind: "stop" });
    const noUsage = await collect(ctx, request(), [finish({ kind: "max-tokens" })]);
    expect(finishOf(noUsage).reason).toEqual({ kind: "max-tokens" });
  });
});
