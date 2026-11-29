// End-to-end: the Provider Plugin's HarnessProcess starts the real dsh with the embedded Bundle in a
// throwaway Harness Home, against dsh's mock LLM server. Needs dsh 0.2.2-rc.5 and Node.js 24:
// set PASEO_HARNESS_NODE and PASEO_HARNESS_DSH, or install them with mise (see mise.toml).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startMockLlmServer, type MockLlmServer } from "@deepseek-ai/dsh-llm-mock-server";
import type { ProviderEvent, ProviderInput } from "@getpaseo/plugin/server/provider";
import type { HarnessSessionContext } from "@supermomonga/paseo-harness-protocol";
import { HarnessProcess } from "../../provider/server/harness-process.js";
import { provisionProfile } from "../../provider/server/runtime/profile.js";

const MISE = join(process.env.HOME ?? "", ".local", "share", "mise", "installs");
const node = process.env.PASEO_HARNESS_NODE ?? join(MISE, "node", "24.14.0", "bin", "node");
const entry =
  process.env.PASEO_HARNESS_DSH ??
  join(MISE, "npm-deepseek-ai-dsh", "0.2.2-rc.5", "lib", "node_modules", "@deepseek-ai", "dsh", "lib", "bin.js");
const available = existsSync(node) && existsSync(entry);

const CONTEXT: HarnessSessionContext = {
  capabilities: ["prompt.message", "prompt.command", "prompt.steer", "session.configure", "session.persistence", "session.metrics", "permission"],
  depth: 0,
  limits: { maxDepth: 1, maxActiveChildren: 8 },
};

class Session {
  readonly events: ProviderEvent[] = [];
  private readonly waiters: Array<{ match: (e: ProviderEvent) => boolean; resolve: (e: ProviderEvent) => void }> = [];

  constructor(readonly process: HarnessProcess) {
    process.onMessage((message) => {
      if (message.type !== "event") return;
      this.events.push(message.event);
      for (const waiter of [...this.waiters])
        if (waiter.match(message.event)) {
          this.waiters.splice(this.waiters.indexOf(waiter), 1);
          waiter.resolve(message.event);
        }
    });
  }

  send(input: ProviderInput, context?: HarnessSessionContext): void {
    this.process.send({ type: "input", input, ...(context ? { context } : {}) });
  }

  next<T extends ProviderEvent["type"]>(type: T, match: (e: Extract<ProviderEvent, { type: T }>) => boolean = () => true, timeoutMs = 30_000) {
    const found = this.events.find((e) => e.type === type && match(e as Extract<ProviderEvent, { type: T }>));
    if (found) return Promise.resolve(found as Extract<ProviderEvent, { type: T }>);
    return new Promise<Extract<ProviderEvent, { type: T }>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out waiting for ${type}\nevents: ${JSON.stringify(this.events).slice(0, 3000)}\nstderr: ${this.process.stderr()}`)), timeoutMs);
      this.waiters.push({
        match: (e) => e.type === type && match(e as Extract<ProviderEvent, { type: T }>),
        resolve: (e) => {
          clearTimeout(timer);
          resolve(e as Extract<ProviderEvent, { type: T }>);
        },
      });
    });
  }
}

describe.skipIf(!available)("paseo-harness end to end", () => {
  let home: string;
  let workspace: string;
  let llm: MockLlmServer;

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), "ph-e2e-home-"));
    workspace = await mkdtemp(join(tmpdir(), "ph-e2e-work-"));
    await writeFile(join(workspace, "README.md"), "# Hello\n");
    await provisionProfile({ home, node, entry });
    llm = await startMockLlmServer({
      apiKey: "mock-key",
      sequence: ["reasoning_success", "tool_call_success", "success"],
      repeatLast: true,
      successText: "Hello from the mock model.",
      reasoningText: "Thinking about it.",
      toolName: "glob",
      toolArguments: JSON.stringify({ pattern: "*.md" }),
      chunkSize: 4,
    });
  }, 120_000);

  afterAll(async () => {
    await llm?.close();
    await rm(home, { recursive: true, force: true });
    await rm(workspace, { recursive: true, force: true });
  });

  const spawn = (role: "session" | "catalog") =>
    HarnessProcess.spawn(
      { node, entry, home },
      {
        role,
        cwd: workspace,
        env: { ...process.env, DSH_TELEMETRY_MODE: "DISABLED", DEEPSEEK_API_KEY: "mock-key", DEEPSEEK_BASE_URL: `${llm.baseURL}/v1` },
      },
    );

  test("answers a catalog request with the four modes", async () => {
    const session = new Session(spawn("catalog"));
    await session.process.ready;
    session.send({ type: "catalog", requestId: "c1" }, CONTEXT);
    const catalog = await session.next("catalog");
    expect(catalog.catalog.modes.map((mode) => mode.id)).toEqual(["plan", "ask", "auto", "full-access"]);
    expect(catalog.catalog.defaultMode).toBe("ask");
    await session.process.close();
  }, 60_000);

  test("runs a session: streams text and reasoning, maps a tool call, and completes turns", async () => {
    const session = new Session(spawn("session"));
    const ready = await session.process.ready;
    expect(ready.bundleVersion).toBe("0.1.0");
    session.send(
      {
        type: "session.open",
        requestId: "open-1",
        sessionId: "s1",
        history: "skip",
        config: { cwd: workspace, env: {}, mcpServers: {}, settings: {}, persist: true, mode: "full-access", model: "deepseek-official/deepseek-flash" },
      },
      CONTEXT,
    );
    const opened = await session.next("session.opened");
    expect(opened.restoration).toBe("core");
    expect((opened.persistence?.data as { dshSessionId?: string }).dshSessionId).toBeString();
    await session.next("session.ready");
    const config = await session.next("session.config");
    expect(config.config.mode).toBe("full-access");
    expect(config.config.model).toBe("deepseek-official/deepseek-flash");

    session.send({ type: "session.prompt", sessionId: "s1", prompt: { clientMessageId: "m1", delivery: "auto", input: { type: "message", content: [{ type: "text", text: "Say hello" }] } } });
    const result = await session.next("session.prompt_result", (e) => e.clientMessageId === "m1");
    expect(result.result.type).toBe("turn");
    const turnId = (result.result as { turnId: string }).turnId;
    await session.next("session.turn", (e) => e.turnId === turnId && e.state === "started");
    const done = await session.next("session.turn", (e) => e.turnId === turnId && e.state !== "started");
    expect(done.state).toBe("completed");
    const items = session.events.flatMap((e) => (e.type === "timeline.item" ? [e.item] : []));
    expect(items.some((item) => item.type === "user_message" && item.clientMessageId === "m1")).toBe(true);
    expect(items.some((item) => item.type === "reasoning" && item.text.includes("Thinking"))).toBe(true);
    expect(items.some((item) => item.type === "assistant_message" && item.text.includes("Hello from the mock model."))).toBe(true);
    expect(session.events.some((e) => e.type === "session.usage")).toBe(true);

    session.send({ type: "session.prompt", sessionId: "s1", prompt: { clientMessageId: "m2", delivery: "auto", input: { type: "message", content: [{ type: "text", text: "List markdown files" }] } } });
    const second = await session.next("session.prompt_result", (e) => e.clientMessageId === "m2");
    const secondTurn = (second.result as { turnId: string }).turnId;
    const secondDone = await session.next("session.turn", (e) => e.turnId === secondTurn && e.state !== "started");
    expect(secondDone.state).toBe("completed");
    const tool = session.events
      .flatMap((e) => (e.type === "timeline.item" && e.item.type === "tool_call" ? [e.item] : []))
      .filter((item) => item.name === "glob")
      .at(-1);
    expect(tool?.status).toBe("completed");
    expect(tool?.detail.type).toBe("search");

    session.send({ type: "session.close", requestId: "close-1", sessionId: "s1" });
    await session.next("request.completed", (e) => e.requestId === "close-1");
    await session.process.close();
  }, 120_000);
});
