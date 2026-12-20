import { describe, expect, test } from "bun:test";
import { LlmError, resolveRetryPolicy, type GenerateOptions, type RequestMessage, type StreamChunk } from "@deepseek-ai/dsh-llm";
import type { RouteBlock, RouterConfig } from "../../provider/server/protocol.js";
import { retryDelay, RouterService, unwrapMessages, wrapReplay, type RouterEvent } from "./router.js";

type Script = (options: GenerateOptions) => AsyncGenerator<StreamChunk>;

const text = (value: string): Script =>
  async function* () {
    yield { type: "usage", usage: { inputTokens: 1, outputTokens: 1 } } as never;
    yield { type: "text-delta", index: 0, text: value } as never;
    yield { type: "finish", reason: { kind: "stop" }, replayState: { response: { id: `resp-${value}` } } } as never;
  };
const fail = (code: string, extra: Record<string, unknown> = {}): Script =>
  async function* () {
    yield { type: "usage", usage: { inputTokens: 1, outputTokens: 0 } } as never;
    yield { type: "finish", reason: { kind: "error", failure: { message: `${code} happened`, code, ...extra } } } as never;
  };
const breakAfterText: Script = async function* () {
  yield { type: "text-delta", index: 0, text: "partial" } as never;
  yield { type: "finish", reason: { kind: "error", failure: { message: "stream closed", code: "STREAM_CLOSED" } } } as never;
};

interface Fake {
  service: RouterService;
  calls: Array<{ provider: string; model: string; reasoningEffort?: string }>;
  blocks: RouteBlock[];
  events: RouterEvent[];
  scripts: Record<string, Script[]>;
  setRouters(routers: RouterConfig[]): void;
}

function fake(
  routers: RouterConfig[],
  options: {
    infos?: Record<string, { contextWindow?: number; images?: boolean; efforts?: string[] } | null>;
    maxRetries?: number;
  } = {},
): Fake {
  const scripts: Record<string, Script[]> = {};
  const calls: Fake["calls"] = [];
  const blocks: RouteBlock[] = [];
  const events: RouterEvent[] = [];
  let current = routers;
  const infoOf = (provider: string, model: string) => {
    const spec = options.infos?.[provider];
    if (spec === null) throw new LlmError(`no adapter registered for provider "${provider}"`, "NO_ADAPTER");
    return {
      provider,
      id: model,
      name: model.toUpperCase(),
      context: { contextWindow: spec?.contextWindow ?? 100_000 },
      inputModalities: spec?.images === false ? ["text"] : ["text", "image"],
      reasoning: { efforts: (spec?.efforts ?? ["low", "high"]).map((id) => ({ id, name: id })) },
    };
  };
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    get: () => undefined,
    llm: {
      providerRetryPolicy: () =>
        resolveRetryPolicy({ mode: "normal", maxRetries: options.maxRetries ?? 1, backoff: { initialDelayMs: 1, maxDelayMs: 5, jitterRatio: 0 } }, "test"),
      resolveModelInfo: async (provider: string, model: string) => infoOf(provider, model),
      listProviders: () => [...new Set(current.flatMap((router) => router.routes.map((route) => route.provider)))].map((id) => ({ id, name: id.toUpperCase() })),
      listModels: async (provider: string) =>
        current.flatMap((router) => router.routes.filter((route) => route.provider === provider).map((route) => ({ provider, id: route.model, name: route.model.toUpperCase() }))),
      prepareCall: async (config: { provider: string; model: string }, _signal: unknown, configure?: (controls: object, model: unknown) => object) => {
        const controls = configure ? configure({}, infoOf(config.provider, config.model)) : {};
        const resolved = { ...config, ...controls };
        calls.push(resolved as Fake["calls"][number]);
        const script = scripts[config.provider]?.shift();
        if (script === undefined) throw new Error(`no script left for ${config.provider}`);
        return { config: resolved, stream: script };
      },
    },
  };
  const service = new RouterService(ctx as never, { routers: { get: () => current } } as never);
  service.connect({ block: (block) => blocks.push(block), reading: () => {} });
  service.on((event) => events.push(event));
  return {
    service,
    calls,
    blocks,
    events,
    scripts,
    setRouters: (next) => {
      current = next;
      service.setRouters(next);
    },
  };
}

const ROUTER: RouterConfig = {
  id: "flash",
  name: "Flash Router",
  returnTo: "request",
  routes: [
    { provider: "go", model: "flash", enabled: true, effort: "default" },
    { provider: "goat", model: "flash", enabled: true, effort: "low" },
  ],
};

const request = (patch: Partial<GenerateOptions> = {}): GenerateOptions =>
  ({ provider: "router", model: "flash", messages: [{ role: "user", id: "u1", content: [{ type: "text", text: "hi" }], source: { kind: "user" } }], sessionId: "s1", ...patch }) as never;

async function run(service: RouterService, options = request()): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = [];
  for await (const chunk of service.stream(options)) chunks.push(chunk);
  return chunks;
}

const textOf = (chunks: StreamChunk[]) => chunks.filter((chunk) => chunk.type === "text-delta").map((chunk) => (chunk as { text: string }).text).join("");
const finishOf = (chunks: StreamChunk[]) => chunks.find((chunk) => chunk.type === "finish") as Extract<StreamChunk, { type: "finish" }>;

describe("Model Router requests", () => {
  test("a used-up quota moves the request to the next Route at once, and rests the whole provider", async () => {
    const f = fake([ROUTER]);
    f.scripts.go = [fail("QUOTA")];
    f.scripts.goat = [text("from goat"), text("again")];
    const chunks = await run(f.service);
    expect(textOf(chunks)).toBe("from goat");
    // The failed attempt's usage is not passed on.
    expect(chunks.filter((chunk) => chunk.type === "usage")).toHaveLength(1);
    expect(finishOf(chunks).replayState).toEqual({ response: { paseoRouter: { provider: "goat", model: "flash" }, inner: { id: "resp-from goat" } } });
    expect(f.blocks).toHaveLength(1);
    expect(f.blocks[0]).toMatchObject({ scope: "provider", provider: "go", code: "QUOTA" });
    const served = f.events.find((event) => event.type === "served") as Extract<RouterEvent, { type: "served" }>;
    expect(served.route.provider).toBe("goat");
    expect(served.passed.map((note) => note.route.provider)).toEqual(["go"]);
    expect(f.service.served("s1")).toEqual({ provider: "goat", model: "flash" });

    // The rest holds for the next request: the first Route is not asked again.
    expect(textOf(await run(f.service))).toBe("again");
    expect(f.calls.map((call) => call.provider)).toEqual(["go", "goat", "goat"]);
    const state = await f.service.agentState("flash", "s1");
    expect(state?.serving?.provider).toBe("goat");
    expect(state?.routes.map((route) => route.status)).toEqual(["blocked", "ready"]);
  });

  test("a temporary failure runs the Route's own retries first, then rests only that Route", async () => {
    const f = fake([ROUTER], { maxRetries: 1 });
    f.scripts.go = [fail("SERVER"), fail("SERVER")];
    f.scripts.goat = [text("ok")];
    expect(textOf(await run(f.service))).toBe("ok");
    expect(f.calls.map((call) => call.provider)).toEqual(["go", "go", "goat"]);
    expect(f.blocks[0]).toMatchObject({ scope: "route", provider: "go", model: "flash", reason: "server after 1 retry" });
  });

  test("an authentication failure, or one after the answer began, reaches the agent unchanged", async () => {
    const f = fake([ROUTER]);
    f.scripts.go = [fail("AUTH"), breakAfterText];
    const refused = await run(f.service);
    expect(finishOf(refused).reason).toMatchObject({ kind: "error", failure: { code: "AUTH" } });
    const broken = await run(f.service);
    expect(textOf(broken)).toBe("partial");
    expect(finishOf(broken).reason).toMatchObject({ kind: "error", failure: { code: "STREAM_CLOSED" } });
    expect(f.calls.map((call) => call.provider)).toEqual(["go", "go"]);
    expect(f.blocks).toEqual([]);
  });

  test("when every Route rests, the request waits for the first to recover, and goes back to it", async () => {
    const f = fake([ROUTER]);
    f.scripts.go = [fail("QUOTA", { providerRetryAfterMs: 1 }), text("back on go")];
    f.scripts.goat = [fail("QUOTA", { providerRetryAfterMs: 1 })];
    const started = Date.now();
    expect(textOf(await run(f.service))).toBe("back on go");
    // Each rest lasts at least a second.
    expect(Date.now() - started).toBeGreaterThanOrEqual(900);
    const waiting = f.events.find((event) => event.type === "waiting") as Extract<RouterEvent, { type: "waiting" }>;
    expect(waiting.passed.map((note) => note.route.provider)).toEqual(["go", "goat"]);
    const served = f.events.find((event) => event.type === "served") as Extract<RouterEvent, { type: "served" }>;
    expect(served).toMatchObject({ waited: true, route: { provider: "go" } });
    expect((await f.service.agentState("flash", "s1"))?.waitingUntil).toBeUndefined();
  });

  test("a Router that goes back at the next turn keeps the Route that served this turn", async () => {
    const f = fake([{ ...ROUTER, returnTo: "turn" }]);
    f.service.turnStarted("s1");
    f.scripts.go = [fail("QUOTA", { providerRetryAfterMs: 1 }), text("next turn on go")];
    f.scripts.goat = [text("first"), text("same turn")];
    await run(f.service);
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    // go has recovered, but this turn stays on goat.
    expect(textOf(await run(f.service))).toBe("same turn");
    f.service.turnStarted("s1");
    expect(textOf(await run(f.service))).toBe("next turn on go");
    const back = f.events.filter((event) => event.type === "served").at(-1) as Extract<RouterEvent, { type: "served" }>;
    expect(back).toMatchObject({ route: { provider: "go" }, previous: { provider: "goat" } });
  });

  test("Routes that cannot take the request are skipped: no images, too short a window, or not served by dsh", async () => {
    const f = fake([{ ...ROUTER, routes: [...ROUTER.routes, { provider: "gone", model: "x", enabled: true, effort: "default" }] }], {
      infos: { go: { images: false }, goat: { contextWindow: 10 }, gone: null },
    });
    const image = request({
      messages: [{ role: "user", id: "u1", content: [{ type: "image", image: { id: "i", mimeType: "image/png", width: 1, height: 1, bytes: 1 } }], source: { kind: "user" } }] as never,
    });
    await expect(run(f.service, image)).rejects.toMatchObject({ code: "ROUTER_UNAVAILABLE" });
    expect(f.calls).toEqual([]);
  });

  test("the first Route's window overflow goes to dsh, which compacts for it", async () => {
    const f = fake([ROUTER]);
    f.scripts.go = [fail("CONTEXT_WINDOW_EXCEEDED")];
    expect(finishOf(await run(f.service)).reason).toMatchObject({ failure: { code: "CONTEXT_WINDOW_EXCEEDED" } });
  });

  test("each Route gets the agent's level when it takes it, else the Router's level for it", async () => {
    const f = fake([ROUTER], { infos: { go: { efforts: ["low", "high"] }, goat: { efforts: ["low", "medium"] } } });
    f.scripts.go = [text("a"), fail("QUOTA")];
    f.scripts.goat = [text("b")];
    await run(f.service, request({ reasoningEffort: "high" as never }));
    await run(f.service, request({ reasoningEffort: "high" as never }));
    expect(f.calls).toEqual([
      { provider: "go", model: "flash", reasoningEffort: "high" },
      { provider: "go", model: "flash", reasoningEffort: "high" },
      { provider: "goat", model: "flash", reasoningEffort: "low" },
    ]);
  });

  test("a deleted Router fails its next request, and edits apply from the next request", async () => {
    const f = fake([ROUTER]);
    f.setRouters([{ ...ROUTER, routes: [ROUTER.routes[1]!] }]);
    f.scripts.goat = [text("only goat")];
    expect(textOf(await run(f.service))).toBe("only goat");
    f.setRouters([]);
    await expect(run(f.service)).rejects.toThrow('The Model Router "flash" no longer exists');
  });

  test("a Router reports its first Route's window and image support, every level its Routes take, and Router Default", async () => {
    const f = fake([ROUTER], { infos: { go: { contextWindow: 64_000, images: false, efforts: ["low", "high"] }, goat: { efforts: ["turbo"] } } });
    const info = await f.service.resolve("flash");
    expect(info.context?.contextWindow).toBe(64_000);
    expect(info.inputModalities).toEqual(["text"]);
    expect(info.reasoning?.efforts.map((effort) => String(effort.id))).toEqual(["low", "high", "turbo", "off", "minimal", "medium", "xhigh", "max"]);
    expect((await f.service.thinkingOptions("flash")).map((option) => option.id)).toEqual(["default", "low", "high"]);
  });

  test("a session's active Route is the Route serving it, else the first Route that can serve next", async () => {
    const other: RouterConfig = {
      id: "other",
      name: "Other Router",
      returnTo: "request",
      routes: [{ provider: "third", model: "other-model", enabled: true, effort: "default" }],
    };
    const f = fake([ROUTER, other]);
    expect(f.service.activeRoute("flash", "s1")?.provider).toBe("go");
    expect(f.service.activeRoute("other", "s1")?.provider).toBe("third");
    expect(f.service.activeRoute("missing", "s1")).toBeUndefined();

    const until = Date.now() + 60_000;
    f.service.setShared({ blocks: [{ scope: "provider", provider: "go", until, reason: "quota or credit used up", at: Date.now() }], readings: [] });
    expect(f.service.activeRoute("flash", "s1")?.provider).toBe("goat");
    f.service.setShared({ blocks: [], readings: [] });

    f.scripts.go = [fail("QUOTA")];
    f.scripts.goat = [text("ok")];
    await run(f.service);
    expect(f.service.activeRoute("flash", "s1")?.provider).toBe("goat");
    // A serving Route of one Router is not inherited by another Router in the same session.
    expect(f.service.activeRoute("other", "s1")?.provider).toBe("third");
  });
});

describe("Model Router replay state", () => {
  test("an answer names the Route that gave it, and goes back to that Route's adapter with its own state", () => {
    const wrapped = wrapReplay({ provider: "goat", model: "flash" }, { response: { id: "r1" }, blocks: [{ sig: 1 }] });
    const messages = [
      { role: "assistant", id: "a1", content: [], source: { kind: "model", provider: "router", model: "flash", replayState: wrapped } },
      { role: "assistant", id: "a2", content: [], source: { kind: "model", provider: "router", model: "flash", replayState: { response: { other: true } } } },
      { role: "assistant", id: "a3", content: [], source: { kind: "model", provider: "go", model: "flash", replayState: { response: 1 } } },
    ] as unknown as RequestMessage[];
    const [first, second, third] = unwrapMessages(messages) as Array<{ source: unknown }>;
    expect(first!.source).toEqual({ kind: "model", provider: "goat", model: "flash", replayState: { response: { id: "r1" }, blocks: [{ sig: 1 }] } });
    expect(second!.source).toEqual({ kind: "model", provider: "router", model: "flash" });
    expect(third).toBe(messages[2] as never);
  });
});

describe("Route retries", () => {
  const normal = resolveRetryPolicy({ mode: "normal", maxRetries: 2, backoff: { initialDelayMs: 100, maxDelayMs: 1_000, jitterRatio: 0 } }, "t");
  const always = resolveRetryPolicy({ mode: "always", backoff: { initialDelayMs: 100, maxDelayMs: 1_000, jitterRatio: 0 } }, "t");
  test("follow the Route's policy: its codes, its count, and Retry-After within its longest delay", () => {
    expect(retryDelay(normal, { code: "SERVER", message: "" }, 0)).toBe(100);
    expect(retryDelay(normal, { code: "SERVER", message: "" }, 1)).toBe(200);
    expect(retryDelay(normal, { code: "SERVER", message: "" }, 2)).toBeUndefined();
    expect(retryDelay(normal, { code: "STREAM_CLOSED", message: "" }, 0)).toBeUndefined();
    expect(retryDelay(normal, { code: "RATE_LIMIT", message: "", providerRetryAfterMs: 700 }, 0)).toBe(700);
    expect(retryDelay(normal, { code: "RATE_LIMIT", message: "", providerRetryAfterMs: 5_000 }, 0)).toBeUndefined();
    expect(retryDelay(always, { code: "RATE_LIMIT", message: "", providerRetryAfterMs: 5_000 }, 9)).toBe(1_000);
  });
});
