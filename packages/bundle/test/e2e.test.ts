// End-to-end: the Provider Plugin's HarnessProcess starts the real dsh with the embedded Bundle in a
// throwaway Harness Home, against dsh's mock LLM server. Needs dsh 0.4.0-rc.2 and Node.js 24.22.3:
// set PASEO_HARNESS_NODE and PASEO_HARNESS_DSH, or install them with mise (see mise.toml).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { zstdDecompressSync } from "node:zlib";
import { createServer as createHttpServer, request as httpRequest } from "node:http";
import { connect as connectTcp } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { startMockLlmServer, type MockLlmServer } from "@deepseek-ai/dsh-llm-mock-server";
import type { ProviderEvent, ProviderInput } from "@getpaseo/plugin/server/provider";
import type { HarnessSessionContext, HarnessState } from "../../provider/server/protocol.js";
import { HarnessProcess } from "../../provider/server/harness-process.js";
import { profileDirectory, provisionProfile } from "../../provider/server/runtime/profile.js";
import { readMemoryTopic, resolveMemoryProject, saveMemoryTopic } from "../../provider/server/memory-store.js";
import { MEMORY_EXTRACTION_CONFLICT_MESSAGE } from "../../provider/shared/memory-rules.js";

const MISE = join(process.env.HOME ?? "", ".local", "share", "mise", "installs");
const node = process.env.PASEO_HARNESS_NODE ?? join(MISE, "node", "24.22.3", "bin", "node");
const entry =
  process.env.PASEO_HARNESS_DSH ??
  join(MISE, "npm-deepseek-ai-dsh", "0.4.0-rc.2", "lib", "node_modules", "@deepseek-ai", "dsh", "lib", "bin.js");
const available = existsSync(node) && existsSync(entry);

const CONTEXT: HarnessSessionContext = {
  capabilities: ["prompt.message", "prompt.command", "prompt.steer", "session.configure", "session.persistence", "session.metrics", "permission", "permission.tool_policy"],
  depth: 0,
  limits: { maxDepth: 1, maxActiveChildren: 8 },
};

/** Writes the DeepSeek key into dsh's credential file, as the Models tab's Apply does. */
const writeDeepSeekKey = (home: string, key = "mock-key") =>
  writeFile(join(home, ".credentials.yaml"), `version: 1\nrefs:\n  DEEPSEEK_API_KEY: ${key}\n`, { mode: 0o600 });

class Session {
  readonly events: ProviderEvent[] = [];
  readonly states: Array<Partial<HarnessState>> = [];
  readonly usageTargets: Array<string | null> = [];
  private readonly queries = new Map<string, (result: { ok: boolean; value?: any; error?: { message: string } }) => void>();
  private queryCount = 0;
  readonly rpcs: Array<{ id: string; call: { method: string; params: unknown } }> = [];
  onRpc: (call: { method: string; params: unknown }) => unknown = () => {
    throw new Error("no rpc handler");
  };
  private readonly waiters: Array<{ match: (e: ProviderEvent) => boolean; resolve: (e: ProviderEvent) => void }> = [];

  constructor(readonly process: HarnessProcess) {
    process.onMessage((message) => {
      if (message.type === "rpc") {
        this.rpcs.push(message);
        let result: { ok: true; value: unknown } | { ok: false; error: { message: string } };
        try {
          result = { ok: true, value: this.onRpc(message.call) };
        } catch (error) {
          result = { ok: false, error: { message: (error as Error).message } };
        }
        process.send({ type: "rpc.result", id: message.id, result });
        return;
      }
      if (message.type === "state") {
        this.states.push(message.state);
        return;
      }
      if (message.type === "usage.target") {
        this.usageTargets.push(message.provider);
        return;
      }
      if (message.type === "query.result") {
        this.queries.get(message.id)?.(message.result as never);
        this.queries.delete(message.id);
        return;
      }
      if (message.type !== "event") return;
      this.events.push(message.event);
      for (const waiter of [...this.waiters])
        if (waiter.match(message.event)) {
          this.waiters.splice(this.waiters.indexOf(waiter), 1);
          waiter.resolve(message.event);
        }
    });
  }

  /** Asks the session a plugin UI question, as the Provider Plugin's RPC handlers do. */
  query(method: string, params: unknown): Promise<{ ok: boolean; value?: any; error?: { message: string } }> {
    const id = `q${++this.queryCount}`;
    return new Promise((resolve) => {
      this.queries.set(id, resolve);
      this.process.send({ type: "query", id, query: { method, params } as never });
    });
  }

  /** Waits until the session reports a state that matches. */
  async state(match: (state: Partial<HarnessState>) => boolean, timeoutMs = 30_000): Promise<Partial<HarnessState>> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = [...this.states].reverse().find(match);
      if (found) return found;
      if (Date.now() > deadline) throw new Error(`timed out waiting for a state: ${JSON.stringify(this.states).slice(-2000)}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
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
    await writeDeepSeekKey(home);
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

  // The Web providers' keys of the machine running the tests stay out of the Harness Home.
  const WEB_KEYS = ["EXA_API_KEY", "PARALLEL_API_KEY", "FIRECRAWL_API_KEY", "KEENABLE_API_KEY", "JINA_API_KEY", "TINYFISH_API_KEY", "TAVILY_API_KEY", "BRAVE_API_KEY"];
  const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !WEB_KEYS.includes(name)));

  const spawn = (role: "session" | "catalog" | "admin", baseURL = llm.baseURL) =>
    HarnessProcess.spawn(
      { node, entry, home },
      {
        role,
        cwd: workspace,
        env: {
          ...baseEnv,
          DSH_TELEMETRY_MODE: "DISABLED",
          // Environment keys are ignored (ADR 62); the stored key above is the one used.
          DEEPSEEK_API_KEY: "env-only-deepseek-key",
          OPENAI_API_KEY: "env-only-openai-key",
          COMMANDCODE_API_KEY: "env-only-commandcode-key",
          SAKURA_AI_ENGINE_API_KEY: "env-only-sakura-key",
          TAVILY_API_KEY: "env-only-tavily-key",
          DEEPSEEK_BASE_URL: `${baseURL}/v1`,
          PASEO_HARNESS_COMMANDCODE_CATALOG: "off",
          PASEO_HARNESS_EXPLABS_CATALOG: "off",
          PASEO_HARNESS_FIREWORKS_NEXUS_CATALOG: "off",
          PASEO_HARNESS_SAKURA_CATALOG: "off",
          PASEO_HARNESS_MISTRAL_VIBE_CATALOG: "off",
        },
      },
    );

  test("answers a catalog request with the four permission modes", async () => {
    const session = new Session(spawn("catalog"));
    await session.process.ready;
    session.send({ type: "catalog", requestId: "c1" }, CONTEXT);
    const catalog = await session.next("catalog");
    expect(catalog.catalog.modes.map((mode) => mode.id)).toEqual(["read-only", "workspace-write", "ask", "full-access", "auto-review"]);
    expect(catalog.catalog.defaultMode).toBe("workspace-write");
    // SAKURA_AI_ENGINE_API_KEY is in the environment only; the built-in route lists no models.
    expect(catalog.catalog.models.some((model: { id: string }) => model.id.startsWith("sakura-ai-engine/"))).toBe(false);
    await session.process.close();
  }, 60_000);

  test("runs a session: streams text and reasoning, maps a tool call, and completes turns", async () => {
    const session = new Session(spawn("session"));
    const ready = await session.process.ready;
    // The Bundle reports its own package version, which a release bumps.
    const { version } = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
    expect(ready.bundleVersion).toBe(version);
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
    const usage = session.events.find((e) => e.type === "session.usage");
    expect(usage?.usage.contextWindowUsedTokens).toBeGreaterThan(0);
    expect(usage?.usage.contextWindowMaxTokens).toBe(1_048_576);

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

  const admin = async (action: unknown) => {
    const harness = spawn("admin");
    await harness.ready;
    const result = await new Promise<{ ok: boolean; value?: any; error?: { message: string } }>((resolve) => {
      harness.onMessage((message) => {
        if (message.type === "admin.result") resolve(message.result as never);
      });
      harness.send({ type: "admin", id: "a1", action: action as never });
    });
    await harness.close();
    return result;
  };

  test("manages providers like dsh Web's Models page: keys, a custom API, and its removal", async () => {
    const before = await admin({ kind: "models.snapshot" });
    expect(before.ok).toBe(true);
    const credentials = await admin({ kind: "credentials.describe" });
    expect(credentials.ok).toBe(true);
    expect(credentials.value.sakura).toHaveProperty("configured");
    expect(credentials.value.sakura).toHaveProperty("writable");
    expect(credentials.value.sakura.configured).toBe(false);
    expect(credentials.value.routerplusPass).toHaveProperty("configured");
    expect(credentials.value.routerplusPass).toHaveProperty("writable");
    const official = before.value.rows.find((row: { provider: string }) => row.provider === "deepseek-official");
    expect(official).toMatchObject({ settingsNs: "llm-deepseek", configured: true });
    expect(official.credential).toMatchObject({ configured: true, source: "file" });
    // Keys in the launch environment do not configure providers or mark their keys as saved.
    expect(before.value.rows.find((row: { provider: string }) => row.provider === "openai").credentialChecks?.OPENAI_API_KEY).toMatchObject({ configured: false });
    expect(before.value.rows.find((row: { provider: string }) => row.provider === "commandcode")).toMatchObject({
      apiKeyEnv: "COMMANDCODE_API_KEY",
      credential: { configured: false },
    });
    const piAi = before.value.namespaces["llm-pi-ai"];
    expect(piAi.protocols).toContain("openai-completions");
    expect(piAi.reasoningLevels).toContain("high");
    expect(piAi.retryModes.map((mode: { mode: string }) => mode.mode)).toEqual(["normal", "always"]);
    expect(before.value.rows.find((row: { provider: string }) => row.provider === "sakura-ai-engine")).toMatchObject({
      displayName: "Sakura AI Engine",
      settingsNs: "llm-sakura-ai-engine",
      active: true,
    });
    expect(before.value.rows.find((row: { provider: string }) => row.provider === "mistral-vibe")).toMatchObject({
      displayName: "Mistral Vibe",
      settingsNs: "llm-mistral-vibe",
      active: true,
      apiKeyEnv: "MISTRAL_VIBE_API_KEY",
    });
    expect(before.value.rows.find((row: { provider: string }) => row.provider === "fireworks-nexus")).toMatchObject({
      displayName: "Fireworks Nexus",
      settingsNs: "llm-fireworks-nexus",
      active: true,
      apiKeyEnv: "FIREWORKS_NEXUS_API_KEY",
    });
    expect(before.value.rows.find((row: { provider: string }) => row.provider === "vercel-token-pass")).toMatchObject({
      displayName: "Vercel Token Pass",
      settingsNs: "llm-vercel-token-pass",
      active: true,
      apiKeyEnv: "VERCEL_TOKEN_PASS_API_KEY",
    });
    expect(before.value.rows.find((row: { provider: string }) => row.provider === "routerplus-pass")).toMatchObject({
      displayName: "RouterPlus Pass",
      settingsNs: "llm-routerplus-pass",
      active: true,
      apiKeyEnv: "ROUTERPLUS_PASS_API_KEY",
    });
    const sakuraModels = await admin({ kind: "route.models", provider: "sakura-ai-engine" });
    expect(sakuraModels.ok).toBe(true);
    expect(sakuraModels.value.models.map((model: { id: string }) => model.id)).toEqual([
      "gpt-oss-120b",
      "preview/gemma-4-31B-it",
      "preview/Qwen3.6-35B-A3B",
      "preview/Kimi-K2.7-Code",
      "preview/GLM-5.3-Flash",
      "preview/DeepSeek-V4.1-Flash-1017",
    ]);
    const vibeModels = await admin({ kind: "route.models", provider: "mistral-vibe" });
    expect(vibeModels.ok).toBe(true);
    expect(vibeModels.value.models.map((model: { id: string }) => model.id)).toEqual([
      "mistral-large-4-0",
      "mistral-5-0-flash",
      "mistral-5-0-nano",
      "mistral-medium-latest",
      "zai-glm-5-3",
      "zai-glm-5-3-flash",
      "zai-glm-5-3-flash-vibe-free",
      "deepseek-v4-1-flash-1017",
    ]);
    const nexusModels = await admin({ kind: "route.models", provider: "fireworks-nexus" });
    expect(nexusModels.ok).toBe(true);
    expect(nexusModels.value.models.map((model: { id: string }) => model.id)).toEqual(["auto"]);
    const tokenPassModels = await admin({ kind: "route.models", provider: "vercel-token-pass" });
    expect(tokenPassModels.ok).toBe(true);
    expect(tokenPassModels.value.models.map((model: { id: string }) => model.id)).toEqual([
      "moonshotai/kimi-k3",
      "moonshotai/kimi-k3.1-pro",
      "zai/glm-5.3",
      "zai/glm-5.3-flash",
      "deepseek/deepseek-v4.1-flash",
      "deepseek/deepseek-v4.1-flash-1017",
      "deepseek/deepseek-v4.1-flash-1214",
      "amazon/ergo-1.0",
    ]);
    const routerPlusPassModels = await admin({ kind: "route.models", provider: "routerplus-pass" });
    expect(routerPlusPassModels.ok).toBe(true);
    expect(routerPlusPassModels.value.models.map((model: { id: string }) => model.id)).toEqual(["deepseek/deepseek-v4.1-flash-1214"]);

    const keyed = await admin({ kind: "models.apply", steps: [{ kind: "credential.set", ref: "DEEPSEEK_API_KEY", value: "mock-key" }], versions: {} });
    expect(keyed.ok).toBe(true);
    expect(keyed.value.completed).toBe(1);
    expect(keyed.value.snapshot.rows.find((row: { provider: string }) => row.provider === "deepseek-official").credential.configured).toBe(true);

    const profile = {
      displayName: "Example Gateway",
      api: "openai-completions",
      baseURL: "http://127.0.0.1:9/v1",
      apiKeyEnv: "EXAMPLE_GW_API_KEY",
      models: [{ id: "example-model", name: "Example", contextWindow: 128000, input: ["text"] }],
    };
    const added = await admin({
      kind: "models.apply",
      steps: [
        { kind: "settings", ns: "llm-pi-ai", ops: [{ op: "set", path: ["providers", "example-gw"], value: profile }] },
        { kind: "credential.set", ref: "EXAMPLE_GW_API_KEY", value: "gw-key-1" },
      ],
      versions: { "llm-pi-ai": piAi.version },
    });
    expect(added.ok).toBe(true);
    expect(added.value.failure).toBeUndefined();
    const row = added.value.snapshot.rows.find((candidate: { provider: string }) => candidate.provider === "example-gw");
    expect(row).toMatchObject({ declared: true, removable: true, apiKeyEnv: "EXAMPLE_GW_API_KEY", credential: { configured: true } });

    // A save from a screen that read the settings before that change is refused.
    const stale = await admin({
      kind: "models.apply",
      steps: [{ kind: "settings", ns: "llm-pi-ai", ops: [{ op: "unset", path: ["providers", "example-gw"] }] }],
      versions: { "llm-pi-ai": piAi.version },
    });
    expect(stale.value.failure).toMatchObject({ step: 0, conflict: true });

    const known = await admin({ kind: "models.discover", settingsNs: "llm-pi-ai", request: { provider: "anthropic" } });
    expect(known.ok).toBe(true);
    expect(known.value.models.length).toBeGreaterThan(0);

    const removed = await admin({
      kind: "models.apply",
      steps: [
        { kind: "credential.unset", ref: "EXAMPLE_GW_API_KEY" },
        { kind: "settings", ns: "llm-pi-ai", ops: [{ op: "unset", path: ["providers", "example-gw"] }] },
      ],
      versions: { "llm-pi-ai": added.value.snapshot.namespaces["llm-pi-ai"].version },
    });
    expect(removed.value.failure).toBeUndefined();
    expect(removed.value.snapshot.rows.some((candidate: { provider: string }) => candidate.provider === "example-gw")).toBe(false);
  }, 120_000);

  test("sets the round limit of new goals in the profile, and returns it to dsh's default", async () => {
    const patch = join(profileDirectory(home), "cordis.patch.yml");
    const before = await admin({ kind: "goals.settings" });
    expect(before.value).toMatchObject({ available: true, value: 256, base: 256 });
    expect(before.value.custom).toBeUndefined();
    const set = await admin({ kind: "goals.apply", maxRounds: 1000, version: before.value.version });
    expect(set.value).toMatchObject({ value: 1000, base: 256, custom: 1000 });
    expect(await readFile(patch, "utf8")).toContain("defaultMaxGoalRounds: 1000");
    const stale = await admin({ kind: "goals.apply", maxRounds: 5, version: before.value.version });
    expect(stale.ok).toBe(false);
    const invalid = await admin({ kind: "goals.apply", maxRounds: 0, version: set.value.version });
    expect(invalid.ok).toBe(false);
    const reset = await admin({ kind: "goals.apply", maxRounds: null, version: set.value.version });
    expect(reset.value).toMatchObject({ value: 256 });
    expect(reset.value.custom).toBeUndefined();
    expect(await readFile(patch, "utf8")).not.toContain("defaultMaxGoalRounds");
  }, 120_000);

  test("edits dsh's built-in plugin settings, and refuses fields and screens it should not", async () => {
    const patch = join(profileDirectory(home), "cordis.patch.yml");
    const before = await admin({ kind: "plugins.settings" });
    expect(before.ok).toBe(true);
    const shell = before.value.namespaces["bash-sandbox"];
    expect(shell.value).toMatchObject({ timeoutMs: 60000, maxOutputBytes: 64000 });
    expect(before.value.namespaces.subagent.value).toEqual({ maxDepth: 1, maxActiveSubagents: 8 });
    const sessionLog = before.value.namespaces["session-log-deepseek"];
    expect(sessionLog.value).toEqual({ enabled: false });
    expect(sessionLog.base).toEqual({ enabled: false });
    const logOn = await admin({
      kind: "plugins.apply",
      ns: "session-log-deepseek",
      ops: [{ op: "set", path: ["enabled"], value: true }],
      version: sessionLog.version,
    });
    expect(logOn.value.namespaces["session-log-deepseek"]).toMatchObject({ value: { enabled: true }, base: { enabled: false }, user: { enabled: true } });
    expect(await readFile(patch, "utf8")).toContain("session-log-deepseek");
    const logReset = await admin({
      kind: "plugins.apply",
      ns: "session-log-deepseek",
      ops: [{ op: "unset", path: ["enabled"] }],
      version: logOn.value.namespaces["session-log-deepseek"].version,
    });
    expect(logReset.value.namespaces["session-log-deepseek"]).toMatchObject({ value: { enabled: false }, base: { enabled: false } });
    expect(await readFile(patch, "utf8")).not.toContain("session-log-deepseek");
    // dsh's own web plugin is off; the Bundle's web service has its own dialog (ADR 32).
    expect(before.value.namespaces.web).toBeUndefined();
    const set = await admin({ kind: "plugins.apply", ns: "bash-sandbox", ops: [{ op: "set", path: ["timeoutMs"], value: 90000 }], version: shell.version });
    expect(set.value.namespaces["bash-sandbox"]).toMatchObject({ value: { timeoutMs: 90000 }, user: { timeoutMs: 90000 } });
    expect(await readFile(patch, "utf8")).toContain("timeoutMs: 90000");
    expect((await admin({ kind: "plugins.apply", ns: "bash-sandbox", ops: [{ op: "unset", path: ["timeoutMs"] }], version: shell.version })).ok).toBe(false);
    expect((await admin({ kind: "plugins.apply", ns: "bash-sandbox", ops: [{ op: "set", path: ["cwd"], value: "/" }], version: set.value.namespaces["bash-sandbox"].version })).ok).toBe(false);
    expect((await admin({ kind: "plugins.apply", ns: "llm-deepseek", ops: [], version: "" })).ok).toBe(false);
    const reset = await admin({ kind: "plugins.apply", ns: "bash-sandbox", ops: [{ op: "unset", path: ["timeoutMs"] }], version: set.value.namespaces["bash-sandbox"].version });
    expect(reset.value.namespaces["bash-sandbox"].value.timeoutMs).toBe(60000);
    expect(await readFile(patch, "utf8")).not.toContain("timeoutMs: 90000");
  }, 120_000);

  test("edits the Web search and fetch orders, time limits, and keys (ADR 32, ADR 33)", async () => {
    const patch = join(profileDirectory(home), "cordis.patch.yml");
    const before = await admin({ kind: "plugins.settings" });
    const web = before.value.web;
    const ids = (rows: Array<{ id: string; enabled: boolean }>) => rows.map((row) => `${row.id}${row.enabled ? "" : " (off)"}`);
    // ADR 33's defaults, with every row registered: the Bundle's Web providers and dsh's.
    expect(ids(web.search)).toEqual(ids(web.defaults.search));
    expect(ids(web.fetch).slice(0, 2)).toEqual(["http", "jina-keyless"]);
    expect(ids(web.search).slice(-2)).toEqual(["deepseek-search-api (off)", "deepseek-official (off)"]);
    expect([...web.search, ...web.fetch].every((row: { registered: boolean }) => row.registered)).toBe(true);
    const row = (kind: "search" | "fetch", id: string, state = web) => state[kind].find((candidate: { id: string }) => candidate.id === id);
    expect(row("fetch", "http")).toMatchObject({ title: "Direct fetch", ready: { deepseekModels: true, otherModels: true } });
    expect(row("search", "exa-keyless")).toMatchObject({ title: "Exa (keyless)", vendor: "exa", needsKey: false, ready: { deepseekModels: true, otherModels: true } });
    // A keyed Web provider is skipped until its key is saved.
    expect(row("search", "tavily")).toMatchObject({ vendor: "tavily", needsKey: true, ready: { deepseekModels: false, otherModels: false } });
    expect(web.keys.map((key: { ref: string }) => key.ref)).toContain("TINYFISH_API_KEY");
    // TAVILY_API_KEY is in the launch environment, but only a saved key counts (ADR 62).
    expect(web.keys.find((key: { ref: string }) => key.ref === "TAVILY_API_KEY").credential.configured).toBe(false);
    expect(web.timeouts.value).toEqual({ searchTimeoutMs: 15000, searchTotalTimeoutMs: 60000, fetchTimeoutMs: 30000, fetchTotalTimeoutMs: 120000 });

    const fetchOrder = web.fetch.map(({ id, enabled }: { id: string; enabled: boolean }) => ({ id, enabled: id === "jina-keyless" ? false : enabled }));
    [fetchOrder[0], fetchOrder[1]] = [fetchOrder[1], fetchOrder[0]];
    const set = await admin({ kind: "web.apply", fetch: fetchOrder, timeouts: { fetchTimeoutMs: 45000 }, keys: [{ ref: "TAVILY_API_KEY", value: "tvly-test-123456" }], version: web.version });
    expect(set.ok).toBe(true);
    expect(ids(set.value.web.fetch).slice(0, 2)).toEqual(["jina-keyless (off)", "http"]);
    expect(set.value.web.timeouts.value.fetchTimeoutMs).toBe(45000);
    expect(row("search", "tavily", set.value.web).ready).toEqual({ deepseekModels: true, otherModels: true });
    expect(set.value.web.keys.find((key: { ref: string }) => key.ref === "TAVILY_API_KEY").credential).toMatchObject({ configured: true, source: "file" });
    const saved = await readFile(patch, "utf8");
    expect(saved).toContain("fetchTimeoutMs: 45000");
    expect(saved).toContain("jina-keyless");
    expect(saved).not.toContain("tvly-test");

    // Refused: a stale screen, a key that is not a Web provider's, and a row listed twice.
    expect((await admin({ kind: "web.apply", timeouts: { fetchTimeoutMs: 20000 }, version: web.version })).ok).toBe(false);
    const current = set.value.web.version;
    expect((await admin({ kind: "web.apply", keys: [{ ref: "DEEPSEEK_API_KEY", value: "x" }], version: current })).ok).toBe(false);
    expect((await admin({ kind: "web.apply", search: [{ id: "brave", enabled: true }, { id: "brave", enabled: false }], version: current })).ok).toBe(false);
    expect((await admin({ kind: "web.apply", timeouts: { searchTimeoutMs: 500 }, version: current })).ok).toBe(false);

    // The default order, sent back, is stored as no order of the user's own.
    const reset = await admin({ kind: "web.apply", fetch: set.value.web.defaults.fetch, timeouts: { fetchTimeoutMs: null }, keys: [{ ref: "TAVILY_API_KEY", value: null }], version: current });
    expect(reset.ok).toBe(true);
    expect(ids(reset.value.web.fetch)).toEqual(ids(web.fetch));
    expect(reset.value.web.keys.find((key: { ref: string }) => key.ref === "TAVILY_API_KEY").credential.configured).toBe(false);
    const after = await readFile(patch, "utf8");
    expect(after).not.toContain("jina-keyless");
    expect(after).not.toContain("fetchTimeoutMs: 45000");
  }, 120_000);

  test("fetches through the Bundle's web service: Direct fetch serves an internal URL, and no other web provider is sent it (ADR 34)", async () => {
    const page = createHttpServer((req, res) => {
      if (req.url === "/down") {
        res.writeHead(503, { "content-type": "text/plain" });
        res.end("Service unavailable");
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<html><head><title>Local page</title></head><body><h1>Local page</h1><p>Served from this computer.</p></body></html>");
    });
    await new Promise<void>((resolve) => page.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${(page.address() as { port: number }).port}`;
    const fetchOnce = async (url: string) => {
      const model = await startMockLlmServer({ apiKey: "mock-key", sequence: ["tool_call_success", "success"], repeatLast: true, successText: "Done.", toolName: "web_fetch", toolArguments: JSON.stringify({ url }), chunkSize: 64 });
      const session = new Session(spawn("session", model.baseURL));
      try {
        await session.process.ready;
        session.send(
          { type: "session.open", requestId: "open-w", sessionId: "w1", history: "skip", config: { cwd: workspace, env: {}, mcpServers: {}, settings: {}, persist: false, mode: "full-access", model: "deepseek-official/deepseek-flash" } },
          CONTEXT,
        );
        await session.next("session.ready");
        session.send({ type: "session.prompt", sessionId: "w1", prompt: { clientMessageId: "w", delivery: "auto", input: { type: "message", content: [{ type: "text", text: "Fetch it" }] } } });
        const result = await session.next("session.prompt_result", (e) => e.clientMessageId === "w");
        const turnId = (result.result as { turnId: string }).turnId;
        await session.next("session.turn", (e) => e.turnId === turnId && e.state !== "started", 60_000);
        const tool = session.events.flatMap((e) => (e.type === "timeline.item" && e.item.type === "tool_call" && e.item.name === "web_fetch" ? [e.item] : [])).at(-1);
        return JSON.stringify(tool);
      } finally {
        await session.process.close();
        await model.close();
      }
    };
    try {
      const served = await fetchOnce(`${origin}/`);
      expect(served).toContain("Fetched with Direct fetch.");
      expect(served).toContain("Served from this computer.");
      const failed = await fetchOnce(`${origin}/down`);
      expect(failed).toContain("No web provider returned a usable result.");
      expect(failed).toContain("Direct fetch (HTTP 503)");
      expect(failed).toContain("an internal URL, which only Direct fetch may fetch");
    } finally {
      page.close();
    }
  }, 180_000);

  test("changes the persona text and switches of dsh's system prompt, and returns them to the defaults", async () => {
    const patch = join(profileDirectory(home), "cordis.patch.yml");
    const before = await admin({ kind: "plugins.settings" });
    const prompt = before.value.systemPrompt;
    expect(prompt).toMatchObject({ available: true, custom: [], variables: ["model", "provider"] });
    // The Bundle's own persona prefix is the base the user changes.
    expect(prompt.base.personaPrefix).toContain("running inside Paseo");
    const local = await startMockLlmServer({ apiKey: "mock-key", sequence: ["success"], repeatLast: true, successText: "OK.", chunkSize: 4 });
    const session = new Session(spawn("session", local.baseURL));
    const requestBody = () =>
      local.requests.at(-1)?.body as { system?: string; messages?: Array<{ role: string; content?: unknown }> } | undefined;
    const textBlocks = (content: unknown): string[] =>
      Array.isArray(content)
        ? content.flatMap((block) =>
            block !== null && typeof block === "object" && (block as { type?: unknown }).type === "text" && typeof (block as { text?: unknown }).text === "string"
              ? [(block as { text: string }).text]
              : [],
          )
        : [];
    const lastSystemUpdate = () => {
      const messages = requestBody()?.messages ?? [];
      for (let index = messages.length - 1; index >= 0; index--)
        if (messages[index]!.role === "system") return textBlocks(messages[index]!.content).join("\n");
      return "";
    };
    const lastSessionContext = () => {
      const messages = requestBody()?.messages ?? [];
      for (let index = messages.length - 1; index >= 0; index--) {
        const message = messages[index]!;
        if (message.role !== "user") continue;
        for (const text of textBlocks(message.content)) if (text.includes("The following information describes your current session")) return text;
      }
      return "";
    };
    try {
      await openSession(session, "full-access");
      expect((await promptAndWait(session, "sp-1", "First")).state).toBe("completed");
      expect(requestBody()?.system).toContain("You are an AI agent powered by DeepSeek Harness.");
      expect(lastSystemUpdate()).toBe("");
      expect(lastSessionContext()).toContain("Current working directory:");
      expect(lastSessionContext()).toContain("Current DSH file policy:");
      const set = await admin({
        kind: "systemPrompt.apply",
        changes: { personaSuffix: "Answer as {{model}}.", includeHarnessIdentity: false, includeRuntimeContext: false },
        version: prompt.version,
      });
      expect(set.value.systemPrompt.value).toMatchObject({
        personaSuffix: "Answer as {{model}}.",
        includeHarnessIdentity: false,
        includeRuntimeContext: false,
        personaPrefix: prompt.base.personaPrefix,
      });
      expect(set.value.systemPrompt.custom.sort()).toEqual(["includeHarnessIdentity", "includeRuntimeContext", "personaSuffix"]);
      expect(await readFile(patch, "utf8")).toContain("personaSuffix: Answer as {{model}}.");
      const unknown = await admin({ kind: "systemPrompt.apply", changes: { personaPrefix: "Hi {{user}}" }, version: set.value.systemPrompt.version });
      expect(unknown.ok).toBe(false);
      expect(unknown.error?.message).toContain('unknown prompt variable "{{user}}"');
      expect((await admin({ kind: "systemPrompt.apply", changes: { personaSuffix: null }, version: prompt.version })).ok).toBe(false);
      // All four fields are volatile in dsh 0.4; the running session reloads the profile and sends the update on its next request.
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect((await promptAndWait(session, "sp-2", "Second")).state).toBe("completed");
      const update = lastSystemUpdate();
      expect(update).toContain("Answer as deepseek-flash.");
      expect(update).toContain("The earlier instructions from harness:identity no longer apply.");
      expect(lastSessionContext()).toContain("Current working directory:");
      expect(lastSessionContext()).not.toContain("Current DSH file policy:");
      const reset = await admin({
        kind: "systemPrompt.apply",
        changes: { personaSuffix: null, includeHarnessIdentity: null, includeRuntimeContext: null },
        version: set.value.systemPrompt.version,
      });
      expect(reset.value.systemPrompt).toMatchObject({ custom: [], value: prompt.base });
      expect(await readFile(patch, "utf8")).not.toContain("personaSuffix");
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect((await promptAndWait(session, "sp-3", "Third")).state).toBe("completed");
      const restored = lastSystemUpdate();
      expect(restored).toContain("You are an AI agent powered by DeepSeek Harness.");
      expect(restored).not.toContain("Answer as deepseek-flash.");
      expect(lastSessionContext()).toContain("Current DSH file policy:");
    } finally {
      await session.process.close();
      await local.close();
    }
  }, 120_000);

  test("gives agents the Harness Home's global AGENTS.md alongside the project's, and follows edits in running and new sessions", async () => {
    const globalFile = join(home, "AGENTS.md");
    const projectFile = join(workspace, "AGENTS.md");
    const local = await startMockLlmServer({ apiKey: "mock-key", sequence: ["success"], repeatLast: true, successText: "OK.", chunkSize: 4 });
    const requestText = () => JSON.stringify(local.requests.at(-1)?.body ?? "");
    await writeFile(globalFile, "GLOBAL-RULE-ONE: Always name the deploy script.\n");
    await writeFile(projectFile, "PROJECT-RULE-ONE: Use the repository's test runner.\n");
    const session = new Session(spawn("session", local.baseURL));
    try {
      await openSession(session, "full-access");
      expect((await promptAndWait(session, "g1", "Say hello")).state).toBe("completed");
      const first = requestText();
      expect(first).toContain("GLOBAL-RULE-ONE");
      expect(first).toContain("PROJECT-RULE-ONE");
      expect(first).toContain("$DSH_HOME/AGENTS.md");
      expect(first.indexOf("GLOBAL-RULE-ONE")).toBeLessThan(first.indexOf("PROJECT-RULE-ONE"));

      // The Plugins tab's editor writes this file; a new session reads the new text instead.
      await writeFile(globalFile, "GLOBAL-RULE-TWO: The updated global rule.\n");
      expect((await promptAndWait(session, "g-run", "Say hello after the edit")).state).toBe("completed");
      const running = requestText();
      expect(running).toContain("Updated instructions from: $DSH_HOME/AGENTS.md");
      expect(running).toContain("GLOBAL-RULE-TWO");
      await session.process.close();

      const next = new Session(spawn("session", local.baseURL));
      try {
        await openSession(next, "full-access");
        expect((await promptAndWait(next, "g2", "Say hello again")).state).toBe("completed");
        const second = requestText();
        expect(second).toContain("GLOBAL-RULE-TWO");
        expect(second).not.toContain("GLOBAL-RULE-ONE");
        expect(second).toContain("PROJECT-RULE-ONE");
      } finally {
        await next.process.close();
      }

      // Saving empty removes the file, and new sessions then load only the project's instructions.
      await rm(globalFile, { force: true });
      const fresh = new Session(spawn("session", local.baseURL));
      try {
        await openSession(fresh, "full-access");
        expect((await promptAndWait(fresh, "g3", "Say hello once more")).state).toBe("completed");
        const third = requestText();
        expect(third).not.toContain("GLOBAL-RULE-TWO");
        expect(third).toContain("PROJECT-RULE-ONE");
      } finally {
        await fresh.process.close();
      }
    } finally {
      await session.process.close();
      await rm(globalFile, { force: true });
      await rm(projectFile, { force: true });
      await local.close();
    }
  }, 180_000);

  test("routes a provider's requests through its own proxy and removes the route header", async () => {
    // dsh never proxies loopback, so the model server listens on a LAN address.
    const lan = Object.values(networkInterfaces())
      .flat()
      .find((address) => address?.family === "IPv4" && !address.internal)?.address;
    if (lan === undefined) return;
    const upstream = await startMockLlmServer({ apiKey: "mock-key", sequence: ["success"], repeatLast: true, host: "0.0.0.0", successText: "Through the proxy." });
    const tunnels: string[] = [];
    let leaked = false;
    // A forward proxy: plain HTTP arrives with an absolute URL, HTTPS as a CONNECT tunnel.
    const proxy = createHttpServer((request, response) => {
      const target = new URL(String(request.url));
      tunnels.push(target.host);
      if (Object.keys(request.headers).some((name) => name.toLowerCase() === "x-paseo-harness-proxy-route")) leaked = true;
      const forward = httpRequest({ host: target.hostname, port: target.port, path: `${target.pathname}${target.search}`, method: request.method, headers: request.headers }, (reply) => {
        response.writeHead(reply.statusCode ?? 502, reply.headers);
        reply.pipe(response);
      });
      forward.on("error", () => response.destroy());
      request.pipe(forward);
    });
    proxy.on("connect", (request, socket, head) => {
      tunnels.push(String(request.url));
      const [host, port] = String(request.url).split(":");
      const target = connectTcp(Number(port), host!, () => {
        socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        target.write(head);
        socket.pipe(target);
        target.pipe(socket);
      });
      socket.on("data", (chunk: Buffer) => {
        if (chunk.toString("latin1").toLowerCase().includes("x-paseo-harness-proxy-route")) leaked = true;
      });
      target.on("error", () => socket.destroy());
      socket.on("error", () => target.destroy());
    });
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    const proxyUrl = `http://127.0.0.1:${(proxy.address() as { port: number }).port}`;
    const port = new URL(upstream.baseURL).port;
    try {
      const snapshot = await admin({ kind: "models.snapshot" });
      const configured = await admin({
        kind: "models.apply",
        steps: [
          {
            kind: "settings",
            ns: "llm-pi-ai",
            ops: [
              {
                op: "set",
                path: ["providers", "proxied-gw"],
                value: { displayName: "Proxied", api: "anthropic-messages", baseURL: `http://${lan}:${port}`, apiKeyEnv: "PROXIED_GW_API_KEY", models: [{ id: "mock-model", contextWindow: 128000, input: ["text"] }] },
              },
            ],
          },
          { kind: "credential.set", ref: "PROXIED_GW_API_KEY", value: "mock-key" },
          { kind: "proxy", provider: "proxied-gw", url: proxyUrl },
        ],
        versions: { "llm-pi-ai": snapshot.value.namespaces["llm-pi-ai"].version },
      });
      expect(configured.value.failure).toBeUndefined();
      expect(configured.value.snapshot.proxies).toEqual({ "proxied-gw": proxyUrl });
      const refused = await admin({ kind: "models.apply", steps: [{ kind: "proxy", provider: "proxied-gw", url: "socks5://127.0.0.1:1080" }], versions: {} });
      expect(refused.value.failure?.message).toMatch(/SOCKS/);

      const session = new Session(spawn("session"));
      await session.process.ready;
      session.send(
        {
          type: "session.open",
          requestId: "open",
          sessionId: "s",
          history: "skip",
          config: { cwd: workspace, env: {}, mcpServers: {}, settings: {}, persist: true, mode: "full-access", model: "proxied-gw/mock-model" },
        },
        CONTEXT,
      );
      await session.next("session.ready");
      expect((await promptAndWait(session, "p1", "Hello")).state).toBe("completed");
      expect(session.events.some((e) => e.type === "timeline.item" && e.item.type === "assistant_message" && e.item.text.includes("Through the proxy."))).toBe(true);
      await session.process.close();
      expect(tunnels).toContain(`${lan}:${port}`);
      expect(leaked).toBe(false);

      const removed = await admin({
        kind: "models.apply",
        steps: [
          { kind: "proxy", provider: "proxied-gw", url: null },
          { kind: "credential.unset", ref: "PROXIED_GW_API_KEY" },
          { kind: "settings", ns: "llm-pi-ai", ops: [{ op: "unset", path: ["providers", "proxied-gw"] }] },
        ],
        versions: {},
      });
      expect(removed.value.failure).toBeUndefined();
      expect(removed.value.snapshot.proxies).toBeUndefined();
    } finally {
      proxy.close();
      await upstream.close();
    }
  }, 180_000);

  test("serves a Model Router: a used-up quota hands the request to the next Route, and the host hears of it (ADR 35)", async () => {
    const first = await startMockLlmServer({ apiKey: "mock-key", sequence: ["quota_exceeded"], repeatLast: true });
    const second = await startMockLlmServer({ apiKey: "mock-key", sequence: ["success"], repeatLast: true, successText: "Served by the second Route." });
    const gateway = (name: string, server: MockLlmServer) => ({
      displayName: name,
      api: "anthropic-messages",
      baseURL: server.baseURL,
      apiKeyEnv: `${name.toUpperCase()}_GW_API_KEY`,
      models: [{ id: "mock-model", contextWindow: 128000, input: ["text"] }],
    });
    const route = (provider: string) => ({ provider, model: "mock-model", enabled: true, effort: "default" });
    try {
      const snapshot = await admin({ kind: "models.snapshot" });
      const configured = await admin({
        kind: "models.apply",
        steps: [
          {
            kind: "settings",
            ns: "llm-pi-ai",
            ops: [
              { op: "set", path: ["providers", "first-gw"], value: gateway("First", first) },
              { op: "set", path: ["providers", "second-gw"], value: gateway("Second", second) },
            ],
          },
          { kind: "credential.set", ref: "FIRST_GW_API_KEY", value: "mock-key" },
          { kind: "credential.set", ref: "SECOND_GW_API_KEY", value: "mock-key" },
        ],
        versions: { "llm-pi-ai": snapshot.value.namespaces["llm-pi-ai"].version },
      });
      expect(configured.value.failure).toBeUndefined();

      // The Model Router tab: the Routes on offer, a refused Router, a saved one, and a stale screen.
      const settings = await admin({ kind: "router.settings" });
      expect(settings.ok).toBe(true);
      expect(settings.value.available).toBe(true);
      expect(settings.value.routers).toEqual([]);
      expect(settings.value.routes.find((choice: { provider: string }) => choice.provider === "first-gw")).toMatchObject({ model: "mock-model", label: "mock-model (First)" });
      expect(settings.value.routes.some((choice: { provider: string }) => choice.provider === "router")).toBe(false);
      const bad = await admin({ kind: "router.apply", routers: [{ id: "Mock", name: "Mock Router", returnTo: "request", routes: [route("first-gw")] }], version: settings.value.version });
      expect(bad.ok).toBe(false);
      const router = { id: "mock", name: "Mock Router", returnTo: "request", routes: [route("first-gw"), route("second-gw")] };
      const saved = await admin({ kind: "router.apply", routers: [router], version: settings.value.version });
      expect(saved.ok).toBe(true);
      expect(saved.value.routers).toEqual([router]);
      const stale = await admin({ kind: "router.apply", routers: [], version: settings.value.version });
      expect(stale.error?.message).toMatch(/changed after the screen loaded/);
      expect(await readFile(join(profileDirectory(home), "cordis.patch.yml"), "utf8")).toContain("Mock Router");

      // The model picker lists the Router first, as "<name> (Router)", with Router Default.
      const catalog = new Session(spawn("catalog"));
      await catalog.process.ready;
      catalog.send({ type: "catalog", requestId: "c1" }, CONTEXT);
      const listed = (await catalog.next("catalog")).catalog;
      await catalog.process.close();
      expect(listed.models[0]).toMatchObject({ id: "router/mock", label: "Mock Router (Router)" });
      expect(listed.models[0]!.thinkingOptions?.[0]).toMatchObject({ id: "default", label: "Router Default", isDefault: true });
      expect(listed.defaultModel).not.toBe("router/mock");
      expect(listed.models.some((model: { id: string }) => model.id === "first-gw/mock-model")).toBe(true);

      // A Router that hides its Routes keeps them out of the model picker, but not off the tab (ADR 36).
      const hiding = await admin({ kind: "router.apply", routers: [{ ...router, hideRoutes: true }], version: saved.value.version });
      expect(hiding.ok).toBe(true);
      expect(hiding.value.routers).toEqual([{ ...router, hideRoutes: true }]);
      expect(hiding.value.routes.some((choice: { provider: string }) => choice.provider === "first-gw")).toBe(true);
      const hidden = new Session(spawn("catalog"));
      await hidden.process.ready;
      hidden.send({ type: "catalog", requestId: "c2" }, CONTEXT);
      const relisted = (await hidden.next("catalog")).catalog;
      await hidden.process.close();
      const relistedIds = relisted.models.map((model: { id: string }) => model.id);
      expect(relistedIds).toContain("router/mock");
      expect(relistedIds).not.toContain("first-gw/mock-model");
      expect(relistedIds).not.toContain("second-gw/mock-model");

      // The Router still serves through the hidden Routes.
      const session = new Session(spawn("session"));
      const blocks: Array<Record<string, unknown>> = [];
      session.process.onMessage((message) => {
        if (message.type === "router.block") blocks.push(message.block as never);
      });
      await session.process.ready;
      session.send(
        {
          type: "session.open",
          requestId: "open",
          sessionId: "s",
          history: "skip",
          config: { cwd: workspace, env: {}, mcpServers: {}, settings: {}, persist: true, mode: "full-access", model: "router/mock" },
        },
        CONTEXT,
      );
      await session.next("session.ready");
      const opened = await session.next("session.config");
      expect(opened.config.models.map((model: { id: string }) => model.id)).not.toContain("first-gw/mock-model");
      expect(session.usageTargets).toContain("first-gw");
      const turn = await promptAndWait(session, "p1", "Hello");
      expect(turn.state).toBe("completed");
      const items = session.events.flatMap((e) => (e.type === "timeline.item" ? [e.item] : []));
      expect(items.some((item) => item.type === "assistant_message" && item.text.includes("Served by the second Route."))).toBe(true);
      const notice = (await session.next("timeline.item", (e) => e.item.type === "notification")).item as { message: string };
      expect(notice.message).toContain("Mock Router: using mock-model (Second)");
      expect(notice.message).toContain("quota or credit used up");
      expect(blocks[0]).toMatchObject({ scope: "provider", provider: "first-gw", code: "QUOTA" });
      expect((turn as { metrics?: Array<{ label: string; value: string }> }).metrics).toEqual(
        expect.arrayContaining([
          { label: "Model", value: "second-gw/mock-model" },
          { label: "Router", value: "Mock Router" },
        ]),
      );
      const state = await session.state((candidate) => candidate.router?.serving !== undefined);
      expect(state.router).toMatchObject({ id: "mock", serving: { provider: "second-gw" } });
      expect(state.router?.routes.map((entry) => entry.status)).toEqual(["blocked", "ready"]);
      expect(session.usageTargets.at(-1)).toBe("second-gw");

      // The first Route rests: the next request goes straight to the second.
      const asked = first.requests.length;
      expect((await promptAndWait(session, "p2", "Again")).state).toBe("completed");
      expect(first.requests.length).toBe(asked);

      // A Router deleted on the tab fails the agent's next request.
      session.process.send({ type: "router.config", routers: [] });
      const failed = await promptAndWait(session, "p3", "Once more");
      expect(failed.state).toBe("failed");
      expect((failed as { error?: { message: string } }).error?.message).toContain('The Model Router "mock" no longer exists');

      // Changing the model in the picker to another provider changes the quota target.
      session.send({ type: "session.configure", requestId: "cfg-1", sessionId: "s", changes: { model: "first-gw/mock-model" } });
      await session.next("session.config", (event) => event.config.model === "first-gw/mock-model");
      expect(session.usageTargets.at(-1)).toBe("first-gw");
      session.send({ type: "session.configure", requestId: "cfg-2", sessionId: "s", changes: { model: "second-gw/mock-model" } });
      await session.next("session.config", (event) => event.config.model === "second-gw/mock-model");
      expect(session.usageTargets.at(-1)).toBe("second-gw");
      await session.process.close();
    } finally {
      const cleared = await admin({ kind: "router.settings" });
      if (cleared.ok) await admin({ kind: "router.apply", routers: [], version: cleared.value.version });
      await admin({
        kind: "models.apply",
        steps: [
          { kind: "credential.unset", ref: "FIRST_GW_API_KEY" },
          { kind: "credential.unset", ref: "SECOND_GW_API_KEY" },
          { kind: "settings", ns: "llm-pi-ai", ops: [{ op: "unset", path: ["providers", "first-gw"] }, { op: "unset", path: ["providers", "second-gw"] }] },
        ],
        versions: {},
      });
      await first.close();
      await second.close();
    }
  }, 240_000);

  const openSession = async (session: Session, mode: string, context: HarnessSessionContext = CONTEXT) => {
    await session.process.ready;
    session.send(
      {
        type: "session.open",
        requestId: "open",
        sessionId: "s",
        history: "skip",
        config: { cwd: workspace, env: {}, mcpServers: {}, settings: {}, persist: true, mode, model: "deepseek-official/deepseek-flash" },
      },
      context,
    );
    await session.next("session.ready");
  };

  const promptAndWait = async (session: Session, id: string, text: string) => {
    session.send({ type: "session.prompt", sessionId: "s", prompt: { clientMessageId: id, delivery: "auto", input: { type: "message", content: [{ type: "text", text }] } } });
    const result = await session.next("session.prompt_result", (e) => e.clientMessageId === id);
    const turnId = (result.result as { turnId: string }).turnId;
    return session.next("session.turn", (e) => e.turnId === turnId && e.state !== "started", 60_000);
  };

  test("reports decode speed as Tokens/s in the session metrics", async () => {
    const slow = await startMockLlmServer({
      apiKey: "mock-key",
      sequence: ["slow_success"],
      repeatLast: true,
      successText: "Hello from the slow mock model.",
      chunkSize: 4,
      chunkDelayMs: 20,
    });
    try {
      const session = new Session(spawn("session", slow.baseURL));
      await openSession(session, "full-access");
      const done = await promptAndWait(session, "speed-1", "Say hello slowly");
      expect(done.state).toBe("completed");
      const metrics = await session.next("session.metrics", (e) => e.metrics.some((metric) => metric.label === "Tokens/s"));
      const speed = metrics.metrics.find((metric) => metric.label === "Tokens/s");
      expect(speed?.value).toMatch(/^[0-9]{1,3}(?:,[0-9]{3})*(?:\.[0-9])?$/);
      expect(Number(speed?.value.replace(/,/g, ""))).toBeGreaterThan(0);
      await session.process.close();
    } finally {
      await slow.close();
    }
  }, 120_000);

  test("asks before a shell command in the Ask mode and remembers 'allow for this session'", async () => {
    const shell = await startMockLlmServer({
      apiKey: "mock-key",
      sequence: ["tool_call_success", "success", "tool_call_success", "success", "tool_call_success", "success"],
      repeatLast: true,
      toolName: "bash",
      toolArguments: JSON.stringify({ command: "echo paseo-harness", description: "echo" }),
    });
    try {
      const session = new Session(spawn("session", shell.baseURL));
      await openSession(session, "ask");
      const first = promptAndWait(session, "p1", "Run echo");
      const permission = await session.next("session.permission", () => true, 60_000);
      expect(permission.request.kind).toBe("tool");
      expect(permission.request.detail?.type).toBe("shell");
      expect(permission.request.actions?.map((action) => action.id)).toEqual(["allow_once", "allow_session", "deny"]);
      session.send({ type: "session.permission", sessionId: "s", permissionId: permission.request.id, response: { behavior: "allow", selectedActionId: "allow_session" } });
      expect((await first).state).toBe("completed");
      const persisted = await session.next("session.persistence");
      expect((persisted.persistence.data as { allowed: string[] }).allowed).toEqual(["bash\u0000echo paseo-harness"]);
      const permissionsBefore = session.events.filter((e) => e.type === "session.permission").length;
      expect((await promptAndWait(session, "p2", "Run echo again")).state).toBe("completed");
      expect(session.events.filter((e) => e.type === "session.permission").length).toBe(permissionsBefore);
      const tool = session.events.flatMap((e) => (e.type === "timeline.item" && e.item.type === "tool_call" ? [e.item] : [])).at(-1);
      expect(tool?.status).toBe("completed");
      await session.process.close();
    } finally {
      await shell.close();
    }
  }, 180_000);

  test("asks before a shell command without a description in the Ask mode", async () => {
    const shell = await startMockLlmServer({
      apiKey: "mock-key",
      sequence: ["tool_call_success", "success", "tool_call_success", "success"],
      repeatLast: true,
      toolName: "bash",
      toolArguments: JSON.stringify({ command: "echo paseo-harness-no-description" }),
    });
    try {
      const session = new Session(spawn("session", shell.baseURL));
      await openSession(session, "ask");
      const first = promptAndWait(session, "p1", "Run echo");
      const permission = await session.next("session.permission", () => true, 60_000);
      expect(permission.request.kind).toBe("tool");
      expect(permission.request.name).toBe("bash");
      expect(permission.request.description).toBeUndefined();
      expect(permission.request.detail).toMatchObject({ type: "shell", command: "echo paseo-harness-no-description" });
      expect(permission.request.actions?.map((action) => action.id)).toEqual(["allow_once", "allow_session", "deny"]);
      session.send({ type: "session.permission", sessionId: "s", permissionId: permission.request.id, response: { behavior: "allow", selectedActionId: "allow_session" } });
      expect((await first).state).toBe("completed");
      const persisted = await session.next("session.persistence");
      expect((persisted.persistence.data as { allowed: string[] }).allowed).toEqual(["bash\u0000echo paseo-harness-no-description"]);
      const permissionsBefore = session.events.filter((e) => e.type === "session.permission").length;
      expect((await promptAndWait(session, "p2", "Run echo again")).state).toBe("completed");
      expect(session.events.filter((e) => e.type === "session.permission").length).toBe(permissionsBefore);
      const tool = session.events.flatMap((e) => (e.type === "timeline.item" && e.item.type === "tool_call" ? [e.item] : [])).at(-1);
      expect(tool?.status).toBe("completed");
      expect(tool?.detail).toMatchObject({ type: "shell", command: "echo paseo-harness-no-description" });
      await session.process.close();
    } finally {
      await shell.close();
    }
  }, 180_000);

  test("names MCP tool calls and approvals and honors Paseo's tool policy in Ask mode", async () => {
    const mcpDir = await mkdtemp(join(tmpdir(), "ph-mcp-"));
    const mcpScript = join(mcpDir, "server.mjs");
    await writeFile(
      mcpScript,
      `
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
rl.on("line", (line) => {
  if (!line.trim()) return;
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message.id === undefined) return;
  if (message.method === "initialize") {
    send({ jsonrpc: "2.0", id: message.id, result: {
      protocolVersion: message.params?.protocolVersion ?? "2025-03-26",
      capabilities: { tools: {} },
      serverInfo: { name: "test-mcp", version: "1.0.0" },
    } });
  } else if (message.method === "tools/list") {
    send({ jsonrpc: "2.0", id: message.id, result: { tools: [{
      name: "echo_ping",
      description: "Echo a message",
      inputSchema: { type: "object", properties: { message: { type: "string" } }, required: ["message"] },
    }] } });
  } else if (message.method === "tools/call") {
    send({ jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: "pong: " + (message.params?.arguments?.message ?? "") }] } });
  } else if (message.method === "ping") {
    send({ jsonrpc: "2.0", id: message.id, result: {} });
  } else {
    send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } });
  }
});
`,
    );
    const mcpLlm = await startMockLlmServer({
      apiKey: "mock-key",
      sequence: ["tool_call_success", "success", "tool_call_success", "success"],
      repeatLast: true,
      successText: "Pong done.",
      toolName: "mcp__test_mcp__echo_ping",
      toolArguments: JSON.stringify({ message: "hello" }),
      chunkSize: 32,
    });
    const deniedMarker = join(workspace, "policy-denied.txt");
    const deniedLlm = await startMockLlmServer({
      apiKey: "mock-key",
      sequence: ["tool_call_success", "success"],
      repeatLast: true,
      successText: "Stopped.",
      toolName: "bash",
      toolArguments: JSON.stringify({ command: "echo denied > policy-denied.txt", description: "Write a marker file" }),
      chunkSize: 32,
    });
    const mcpServers = { test_mcp: { type: "stdio" as const, command: process.execPath, args: [mcpScript], env: {} } };
    try {
      const session = new Session(spawn("session", mcpLlm.baseURL));
      await session.process.ready;
      session.send(
        {
          type: "session.open",
          requestId: "open",
          sessionId: "s",
          history: "skip",
          config: { cwd: workspace, env: {}, mcpServers, settings: {}, persist: true, mode: "ask", model: "deepseek-official/deepseek-flash" },
        },
        CONTEXT,
      );
      await session.next("session.ready");
      const first = promptAndWait(session, "mcp-1", "Ping through MCP");
      const permission = await session.next(
        "session.permission",
        (event) => event.request.name === "mcp__test_mcp__echo_ping",
        60_000,
      );
      expect(permission.request.mcp).toEqual({ server: "test_mcp", tool: "echo_ping" });
      session.send({
        type: "session.permission",
        sessionId: "s",
        permissionId: permission.request.id,
        response: { behavior: "allow", selectedActionId: "allow_once" },
      });
      expect((await first).state).toBe("completed");
      const calls = session.events.flatMap((event) =>
        event.type === "timeline.item" && event.item.type === "tool_call" && event.item.name === "mcp__test_mcp__echo_ping"
          ? [event.item]
          : [],
      );
      expect(calls.some((item) => item.status === "completed")).toBe(true);
      expect(calls.every((item) => item.mcp?.server === "test_mcp" && item.mcp.tool === "echo_ping")).toBe(true);
      await session.process.close();

      const preapproved = new Session(spawn("session", mcpLlm.baseURL));
      await preapproved.process.ready;
      preapproved.send(
        {
          type: "session.open",
          requestId: "open",
          sessionId: "s",
          history: "skip",
          config: {
            cwd: workspace,
            env: {},
            mcpServers,
            toolPolicy: { preapproved: [{ kind: "mcp", server: "test_mcp", tool: "echo_ping" }] },
            settings: {},
            persist: true,
            mode: "ask",
            model: "deepseek-official/deepseek-flash",
          },
        },
        CONTEXT,
      );
      await preapproved.next("session.ready");
      expect((await promptAndWait(preapproved, "mcp-2", "Ping through MCP again")).state).toBe("completed");
      expect(preapproved.events.some((event) => event.type === "session.permission")).toBe(false);
      const preapprovedCalls = preapproved.events.flatMap((event) =>
        event.type === "timeline.item" && event.item.type === "tool_call" && event.item.name === "mcp__test_mcp__echo_ping"
          ? [event.item]
          : [],
      );
      expect(preapprovedCalls.some((item) => item.status === "completed")).toBe(true);
      expect(preapprovedCalls.every((item) => item.mcp?.server === "test_mcp" && item.mcp.tool === "echo_ping")).toBe(true);
      await preapproved.process.close();

      // Paseo enforces unmatched: "deny" on its side by answering a permission request with a
      // deny. A normal tool stays gated by the policy: it still asks, and the deny stops it.
      const denied = new Session(spawn("session", deniedLlm.baseURL));
      await denied.process.ready;
      denied.send(
        {
          type: "session.open",
          requestId: "open",
          sessionId: "s",
          history: "skip",
          config: {
            cwd: workspace,
            env: {},
            mcpServers: {},
            toolPolicy: { preapproved: [{ kind: "mcp", server: "test_mcp", tool: "echo_ping" }] },
            settings: {},
            persist: true,
            mode: "ask",
            model: "deepseek-official/deepseek-flash",
          },
        },
        CONTEXT,
      );
      await denied.next("session.ready");
      const deniedTurn = promptAndWait(denied, "deny-1", "Write the marker");
      const bashPermission = await denied.next("session.permission", (event) => event.request.name === "bash", 60_000);
      expect(bashPermission.request.mcp).toBeUndefined();
      denied.send({
        type: "session.permission",
        sessionId: "s",
        permissionId: bashPermission.request.id,
        response: { behavior: "deny", message: "Denied by tool policy." },
      });
      expect((await deniedTurn).state).toBe("completed");
      expect(existsSync(deniedMarker)).toBe(false);
      const deniedCalls = denied.events.flatMap((event) =>
        event.type === "timeline.item" && event.item.type === "tool_call" && event.item.name === "bash" ? [event.item] : [],
      );
      expect(deniedCalls.some((item) => item.status === "completed")).toBe(false);
      await denied.process.close();
    } finally {
      await mcpLlm.close();
      await deniedLlm.close();
      await rm(deniedMarker, { force: true });
      await rm(mcpDir, { recursive: true, force: true });
    }
  }, 240_000);

  test("asks before a write leaves the Read Only sandbox, and opens an agent saved as Auto in Workspace Write", async () => {
    const writer = await startMockLlmServer({
      apiKey: "mock-key",
      sequence: ["tool_call_success", "success"],
      repeatLast: true,
      toolName: "write",
      // dsh refuses a write under the read-only sandbox; the agent may retry it with a wider mode,
      // which asks the user.
      toolArguments: JSON.stringify({ file_path: "read-only.txt", content: "no", sandbox_permissions: "workspace-write", justification: "Write a test file." }),
    });
    try {
      const session = new Session(spawn("session", writer.baseURL));
      await openSession(session, "read-only");
      const done = promptAndWait(session, "r1", "Write a file");
      const permission = await session.next("session.permission", () => true, 60_000);
      session.send({ type: "session.permission", sessionId: "s", permissionId: permission.request.id, response: { behavior: "deny" } });
      expect((await done).state).toBe("completed");
      expect(existsSync(join(workspace, "read-only.txt"))).toBe(false);
      await session.process.close();
    } finally {
      await writer.close();
    }
    const legacy = new Session(spawn("session"));
    await openSession(legacy, "auto");
    const config = await legacy.next("session.config", () => true);
    expect(config.config.mode).toBe("workspace-write");
    await legacy.process.close();
  }, 180_000);

  test("shows a todo list once, as Paseo's task list rather than also as a tool call", async () => {
    const todos = await startMockLlmServer({
      apiKey: "mock-key",
      sequence: ["tool_call_success", "success"],
      repeatLast: true,
      toolName: "todo_write",
      toolArguments: JSON.stringify({ todos: [{ content: "Task 1", status: "pending" }, { content: "Task 2", status: "in_progress" }] }),
    });
    try {
      const session = new Session(spawn("session", todos.baseURL));
      await openSession(session, "full-access");
      expect((await promptAndWait(session, "t1", "Make a todo list")).state).toBe("completed");
      const items = session.events.flatMap((e) => (e.type === "timeline.item" ? [e.item] : []));
      expect(items.filter((item) => item.type === "tool_call" && item.name === "todo_write")).toEqual([]);
      const lists = items.flatMap((item) => (item.type === "todo" ? [item] : []));
      expect(lists).toHaveLength(1);
      expect(lists[0]?.items.map((item) => [item.text, item.status])).toEqual([
        ["Task 1", "pending"],
        ["Task 2", "in_progress"],
      ]);
      await session.process.close();
    } finally {
      await todos.close();
    }
  }, 180_000);

  test("creates a Paseo child through the host and turns its completion into a new turn", async () => {
    const delegate = await startMockLlmServer({
      apiKey: "mock-key",
      sequence: ["tool_call_success", "success", "success"],
      repeatLast: true,
      toolName: "subagent",
      toolArguments: JSON.stringify({ description: "Check the readme", prompt: "Read README.md and summarize it." }),
      successText: "Done.",
    });
    try {
      const session = new Session(spawn("session", delegate.baseURL));
      session.onRpc = (call) => {
        if (call.method === "child.create") {
          const params = call.params as { name: string; description: string; model?: string };
          return { id: "agent-child-1", name: params.name, label: params.description, status: "running", parentId: "agent-parent", depth: 1 };
        }
        throw new Error(`unexpected ${call.method}`);
      };
      await openSession(session, "full-access", { ...CONTEXT, agentId: "agent-parent" });
      expect((await promptAndWait(session, "d1", "Delegate")).state).toBe("completed");
      const create = session.rpcs.find((rpc) => rpc.call.method === "child.create");
      // dsh's subagent settings travel with the request, so the host enforces them (ADR 23).
      expect(create?.call.params).toMatchObject({ name: "check-the-readme", description: "Check the readme", limits: { maxDepth: 1, maxActiveChildren: 8 } });
      const tool = session.events.flatMap((e) => (e.type === "timeline.item" && e.item.type === "tool_call" ? [e.item] : [])).at(-1);
      expect(tool?.name).toBe("subagent");
      expect(tool?.detail.type).toBe("sub_agent");
      const turnsBefore = session.events.filter((e) => e.type === "session.turn" && e.state === "started").length;
      session.process.send({
        type: "child.settled",
        notice: { childId: "agent-child-1", name: "check-the-readme", label: "Check the readme", outcome: "finished", message: "The readme says Hello." },
      });
      const started = await session.next("session.turn", (e) => e.state === "started" && session.events.filter((x) => x.type === "session.turn" && x.state === "started").length > turnsBefore);
      const finished = await session.next("session.turn", (e) => e.turnId === started.turnId && e.state !== "started", 60_000);
      expect(finished.state).toBe("completed");
      expect(session.events.some((e) => e.type === "timeline.item" && e.item.type === "notification" && e.item.message.includes("check-the-readme finished"))).toBe(true);
      await session.process.close();
    } finally {
      await delegate.close();
    }
  }, 180_000);

  test("ends a turn with structured output when Paseo sends an output schema", async () => {
    const structured = await startMockLlmServer({
      apiKey: "mock-key",
      sequence: ["tool_call_success", "success"],
      repeatLast: true,
      toolName: "structured_output",
      toolArguments: JSON.stringify({ value: { verdict: "ship", score: 3 } }),
    });
    try {
      const session = new Session(spawn("session", structured.baseURL));
      await openSession(session, "full-access", { ...CONTEXT, capabilities: [...CONTEXT.capabilities, "prompt.output_schema"] });
      session.send({
        type: "session.prompt",
        sessionId: "s",
        prompt: {
          clientMessageId: "o1",
          delivery: "auto",
          input: { type: "message", content: [{ type: "text", text: "Judge it" }] },
          outputSchema: { type: "object", properties: { verdict: { type: "string" }, score: { type: "number" } }, required: ["verdict"] },
        },
      });
      const result = await session.next("session.prompt_result", (e) => e.clientMessageId === "o1");
      const turnId = (result.result as { turnId: string }).turnId;
      const done = await session.next("session.turn", (e) => e.turnId === turnId && e.state !== "started", 60_000);
      expect(done.state).toBe("completed");
      const answer = session.events.flatMap((e) => (e.type === "timeline.item" && e.item.id === `structured:${turnId}` ? [e.item] : []))[0];
      expect(answer?.type).toBe("assistant_message");
      expect(JSON.parse((answer as { text: string }).text)).toEqual({ verdict: "ship", score: 3 });
      await session.process.close();
    } finally {
      await structured.close();
    }
  }, 120_000);

  test("publishes dsh commands and runs one as a Paseo command", async () => {
    const session = new Session(spawn("session"));
    await openSession(session, "ask");
    const commands = await session.next("session.commands");
    const names = commands.commands.map((command) => command.name);
    expect(names).toContain("plan");
    expect(names).toContain("compact");
    session.send({ type: "session.prompt", sessionId: "s", prompt: { clientMessageId: "c1", delivery: "auto", input: { type: "command", name: "plan", arguments: "" } } });
    const result = await session.next("session.prompt_result", (e) => e.clientMessageId === "c1");
    expect(result.result.type).toBe("completed");
    const config = await session.next("session.config", (e) => e.config.providerOptions?.plan_mode === true);
    expect(config.config.mode).toBe("ask");
    expect(config.config.controls?.map((control) => control.key)).toEqual(["plan_mode"]);
    await session.process.close();
  }, 120_000);

  test("publishes a skill added to an open session as a Paseo command", async () => {
    const skill = "paseo-e2e-late-skill";
    const directory = join(workspace, ".agents", "skills", skill);
    const session = new Session(spawn("session"));
    try {
      await openSession(session, "ask");
      const initial = await session.next("session.commands");
      expect(initial.commands.some((command) => command.name === skill)).toBe(false);
      await mkdir(directory, { recursive: true });
      await writeFile(
        join(directory, "SKILL.md"),
        `---\nname: ${skill}\ndescription: Added after the session opened.\n---\n\nUse this skill.\n`,
      );
      const update = await session.next("session.commands", (event) => event.commands.some((command) => command.name === skill), 60_000);
      expect(update.commands.find((command) => command.name === skill)).toMatchObject({
        name: skill,
        description: "Added after the session opened.",
        kind: "skill",
      });
    } finally {
      await session.process.close();
      await rm(directory, { recursive: true, force: true });
    }
  }, 120_000);

  test("keeps plan mode as a toggle that leaves the permission mode alone", async () => {
    const session = new Session(spawn("session"));
    await session.process.ready;
    session.send(
      {
        type: "session.open",
        requestId: "open",
        sessionId: "s",
        history: "skip",
        config: {
          cwd: workspace,
          env: {},
          mcpServers: {},
          settings: {},
          persist: true,
          mode: "full-access",
          model: "deepseek-official/deepseek-flash",
          providerOptions: { plan_mode: true },
        },
      },
      CONTEXT,
    );
    await session.next("session.ready");
    const opened = await session.next("session.config");
    expect(opened.config.mode).toBe("full-access");
    expect(opened.config.providerOptions).toEqual({ plan_mode: true });
    session.send({ type: "session.configure", requestId: "off", sessionId: "s", changes: { providerOptions: { plan_mode: false } } });
    await session.next("request.completed", (e) => e.requestId === "off");
    const off = session.events.filter((e) => e.type === "session.config").at(-1) as Extract<ProviderEvent, { type: "session.config" }>;
    expect(off.config.providerOptions).toEqual({ plan_mode: false });
    expect(off.config.mode).toBe("full-access");
    session.send({ type: "session.configure", requestId: "bad", sessionId: "s", changes: { providerOptions: { fast: true } } });
    const bad = await session.next("request.failed", (e) => e.requestId === "bad");
    expect(bad.error.message).toContain("no provider option fast");
    await session.process.close();
  }, 120_000);

  test("opens an agent saved with the former plan mode in Ask with plan mode on", async () => {
    const session = new Session(spawn("session"));
    await openSession(session, "plan");
    const config = await session.next("session.config");
    expect(config.config.mode).toBe("ask");
    expect(config.config.providerOptions).toEqual({ plan_mode: true });
    await session.process.close();
  }, 120_000);

  test("shows a background job completion as a synthetic tool call in the turn it wakes", async () => {
    const background = await startMockLlmServer({
      apiKey: "mock-key",
      sequence: ["tool_call_success", "success"],
      repeatLast: true,
      successText: "Background job started.",
      toolName: "bash",
      toolArguments: JSON.stringify({
        command: "sleep 3; echo paseo-harness-bg",
        description: "background echo",
        run_in_background: true,
      }),
    });
    try {
      const session = new Session(spawn("session", background.baseURL));
      await openSession(session, "full-access");
      expect((await promptAndWait(session, "bg1", "Start a background job")).state).toBe("completed");
      const listed = await session.state((state) => state.jobs?.some((job) => job.description === "background echo") === true);
      expect(listed.jobs?.find((job) => job.description === "background echo")).toMatchObject({
        label: expect.stringContaining("sleep 3"),
        description: "background echo",
      });
      const completion = await session.next(
        "timeline.item",
        (e) => e.item.type === "tool_call" && e.item.name === "background_job",
        60_000,
      );
      const item = completion.item;
      if (item.type !== "tool_call") throw new Error("expected a tool call");
      expect(item).toMatchObject({
        type: "tool_call",
        name: "background_job",
        status: "completed",
        error: null,
        detail: { type: "plain_text", label: "Completed", icon: "square_terminal" },
        metadata: { synthetic: true, source: "dsh_tool_jobs", status: "completed", kind: "bash", exitCode: 0 },
      });
      expect(item.detail.type === "plain_text" ? item.detail.text : "").toContain("paseo-harness-bg");
      expect(item.metadata?.jobId).toBeString();
      expect(item.callId).toMatch(/^tool-jobs:/);
      expect(
        session.events.some(
          (e) =>
            e.type === "timeline.item" &&
            e.item.type === "notification" &&
            e.item.message.includes("paseo-harness-bg"),
        ),
      ).toBe(false);
      const itemIndex = session.events.indexOf(completion);
      const startedIndices = session.events.flatMap((e, index) =>
        e.type === "session.turn" && e.state === "started" ? [index] : [],
      );
      expect(startedIndices).toHaveLength(2);
      expect(itemIndex).toBeGreaterThan(startedIndices[1]!);
      const woken = session.events[startedIndices[1]!] as Extract<ProviderEvent, { type: "session.turn" }>;
      await session.next("session.turn", (e) => e.turnId === woken.turnId && e.state !== "started", 60_000);
      await session.process.close();
    } finally {
      await background.close();
    }
  }, 180_000);

  test("rewinds the conversation to before a user message by forking the dsh session", async () => {
    const context: HarnessSessionContext = { ...CONTEXT, capabilities: [...CONTEXT.capabilities, "session.revert.conversation"] };
    const session = new Session(spawn("session"));
    await openSession(session, "full-access", context);
    const opened = await session.next("session.opened");
    const original = (opened.persistence?.data as { dshSessionId: string }).dshSessionId;
    expect((await promptAndWait(session, "r1", "First question")).state).toBe("completed");
    expect((await promptAndWait(session, "r2", "Second question")).state).toBe("completed");
    const users = session.events.flatMap((e) => (e.type === "timeline.item" && e.item.type === "user_message" ? [e.item] : []));
    const second = users.find((item) => item.clientMessageId === "r2");
    expect(second?.messageId).toBeString();
    expect(second?.revertToken).toEqual({ messageId: second?.messageId });

    session.send({ type: "session.revert", requestId: "rev", sessionId: "s", token: second!.revertToken!, scope: "conversation" });
    await session.next("request.completed", (e) => e.requestId === "rev");
    const persisted = session.events.filter((e) => e.type === "session.persistence").at(-1) as Extract<ProviderEvent, { type: "session.persistence" }>;
    const forked = (persisted.persistence.data as { dshSessionId: string }).dshSessionId;
    expect(forked).not.toBe(original);
    await session.process.close();

    // Paseo reopens the agent from the new persistence and replays its history.
    const reopened = new Session(spawn("session"));
    await reopened.process.ready;
    reopened.send(
      {
        type: "session.open",
        requestId: "open",
        sessionId: "s2",
        history: "replay",
        persistence: persisted.persistence,
        config: { cwd: workspace, env: {}, mcpServers: {}, settings: {}, persist: true, mode: "full-access", model: "deepseek-official/deepseek-flash" },
      },
      context,
    );
    await reopened.next("session.ready");
    const replayed = reopened.events.flatMap((e) => (e.type === "timeline.item" && e.item.type === "user_message" ? [e.item.text] : []));
    expect(replayed).toEqual(["First question"]);
    const firstToken = reopened.events.find((e) => e.type === "timeline.item" && e.item.type === "user_message");
    expect((firstToken as { item: { revertToken?: unknown } }).item.revertToken).toBeDefined();
    await reopened.process.close();
  }, 180_000);

  test.skipIf(process.platform === "win32")("creates workspace text files with umask permissions and preserves an existing file's mode", async () => {
    const runTool = async (toolName: string, args: unknown, clientMessageId: string) => {
      const model = await startMockLlmServer({
        apiKey: "mock-key",
        sequence: ["tool_call_success", "success"],
        repeatLast: true,
        successText: "Done.",
        toolName,
        toolArguments: JSON.stringify(args),
        chunkSize: 64,
      });
      try {
        const session = new Session(spawn("session", model.baseURL));
        await openSession(session, "full-access");
        expect((await promptAndWait(session, clientMessageId, "Write it")).state).toBe("completed");
        const tool = session.events.flatMap((e) => (e.type === "timeline.item" && e.item.type === "tool_call" && e.item.name === toolName ? [e.item] : [])).at(-1);
        expect(tool?.status).toBe("completed");
        await session.process.close();
      } finally {
        await model.close();
      }
    };
    const modeOf = async (path: string) => (await stat(path)).mode & 0o777;

    const reference = join(workspace, "mode-reference.txt");
    const written = join(workspace, "mode-written.txt");
    await writeFile(reference, "reference\n", { mode: 0o644 });
    await runTool("write", { file_path: "mode-written.txt", content: "written\n" }, "mode-write-create");
    expect(await readFile(written, "utf8")).toBe("written\n");
    expect(await modeOf(written)).toBe(await modeOf(reference));

    const patched = join(workspace, "mode-patched.txt");
    await runTool("apply_patch", { input: "*** Begin Patch\n*** Add File: mode-patched.txt\n+patched\n*** End Patch" }, "mode-patch-create");
    expect(await readFile(patched, "utf8")).toBe("patched\n");
    expect(await modeOf(patched)).toBe(await modeOf(reference));

    const existing = join(workspace, "mode-existing.txt");
    await writeFile(existing, "old\n", { mode: 0o600 });
    await runTool("write", { file_path: "mode-existing.txt", content: "new\n" }, "mode-write-replace");
    expect(await readFile(existing, "utf8")).toBe("new\n");
    expect(await modeOf(existing)).toBe(0o600);

    await Promise.all([reference, written, patched, existing].map((path) => rm(path, { force: true })));
  }, 240_000);

  test("queues a prompt sent while a turn runs and resumes the session after Paseo restarts it", async () => {
    const slow = await startMockLlmServer({
      apiKey: "mock-key",
      sequence: ["slow_success"],
      repeatLast: true,
      successText: "Slow reply.",
      chunkSize: 1,
      chunkDelayMs: 30,
    });
    try {
      const session = new Session(spawn("session", slow.baseURL));
      await session.process.ready;
      session.send(
        {
          type: "session.open",
          requestId: "open",
          sessionId: "s",
          history: "skip",
          config: { cwd: workspace, env: {}, mcpServers: {}, settings: {}, persist: true, mode: "full-access", model: "deepseek-official/deepseek-flash" },
        },
        CONTEXT,
      );
      await session.next("session.ready");
      const persistence = (await session.next("session.opened")).persistence!;

      session.send({ type: "session.prompt", sessionId: "s", prompt: { clientMessageId: "q1", delivery: "auto", input: { type: "message", content: [{ type: "text", text: "First question" }] } } });
      const firstResult = await session.next("session.prompt_result", (e) => e.clientMessageId === "q1");
      const firstTurn = (firstResult.result as { turnId: string }).turnId;
      await session.next("session.turn", (e) => e.turnId === firstTurn && e.state === "started");

      session.send({ type: "session.prompt", sessionId: "s", prompt: { clientMessageId: "q2", delivery: "auto", input: { type: "message", content: [{ type: "text", text: "Second question" }] } } });
      const secondResult = await session.next("session.prompt_result", (e) => e.clientMessageId === "q2");
      const secondTurn = (secondResult.result as { turnId: string }).turnId;
      expect(secondResult.result.type).toBe("turn");
      expect((await session.next("session.turn", (e) => e.turnId === firstTurn && e.state !== "started", 60_000)).state).toBe("completed");
      expect((await session.next("session.turn", (e) => e.turnId === secondTurn && e.state !== "started", 60_000)).state).toBe("completed");
      expect(slow.requests.some((request) => JSON.stringify(request.body).includes("Second question"))).toBe(true);
      await session.process.close();

      // Paseo reopens the persisted provider session after a daemon restart and delivers the
      // queue it kept on the host to the resumed session.
      const reopened = new Session(spawn("session", slow.baseURL));
      reopened.send(
        {
          type: "session.open",
          requestId: "reopen",
          sessionId: "s2",
          history: "replay",
          persistence,
          config: { cwd: workspace, env: {}, mcpServers: {}, settings: {}, persist: true, mode: "full-access", model: "deepseek-official/deepseek-flash" },
        },
        CONTEXT,
      );
      await reopened.next("session.ready");
      const replayed = reopened.events.flatMap((e) => (e.type === "timeline.item" && e.item.type === "user_message" ? [e.item.text] : []));
      expect(replayed).toEqual(["First question", "Second question"]);
      expect((await promptAndWait(reopened, "q3", "Queued after restart")).state).toBe("completed");
      expect(reopened.events.some((e) => e.type === "timeline.item" && e.item.type === "user_message" && e.item.clientMessageId === "q3")).toBe(true);
      await reopened.process.close();
    } finally {
      await slow.close();
    }
  }, 180_000);

  test("answers the plugin UI: trajectory rows and details, the goal, and jobs", async () => {
    const session = new Session(spawn("session"));
    await openSession(session, "full-access");
    await session.state((state) => state.goal === null && Array.isArray(state.jobs));
    expect((await promptAndWait(session, "t1", "List markdown files")).state).toBe("completed");

    const list = await session.query("trajectory.list", {});
    expect(list.ok).toBe(true);
    const kinds = list.value.rows.map((row: { kind: string }) => row.kind);
    expect(kinds).toContain("system");
    expect(kinds).toContain("user");
    expect(kinds).toContain("message");
    expect(list.value.summary.turns).toBeGreaterThanOrEqual(1);
    const model = list.value.rows.find((row: { kind: string }) => row.kind === "message");
    const detail = await session.query("trajectory.detail", { seq: model.seq });
    expect(detail.ok).toBe(true);
    expect(detail.value.raw).toContain("assistant/message");

    const created = await session.query("goal.action", { action: "create", objective: "Write a haiku" });
    expect(created.ok).toBe(true);
    expect(created.value.goal.objective).toBe("Write a haiku");
    const paused = await session.query("goal.action", { action: "pause" });
    expect(paused.value.goal.phase).toBe("paused");
    await session.state((state) => state.goal?.phase === "paused");
    const cleared = await session.query("goal.action", { action: "clear" });
    expect(cleared.value.goal).toBeNull();
    await session.state((state) => state.goal === null);

    const missing = await session.query("jobs.output", { jobId: "nope" });
    expect(missing.ok).toBe(false);
    await session.process.close();
  }, 180_000);

  test("switches to Auto review, dsh's reviewed auto preset", async () => {
    const session = new Session(spawn("session"));
    await openSession(session, "ask");
    session.send({ type: "session.configure", requestId: "cfg", sessionId: "s", changes: { mode: "auto-review" } });
    await session.next("request.completed", (e) => e.requestId === "cfg");
    const config = session.events.filter((e) => e.type === "session.config").at(-1) as Extract<ProviderEvent, { type: "session.config" }>;
    expect(config.config.mode).toBe("auto-review");
    await session.process.close();
  }, 120_000);

  const isolatedEnv = (home: string, cwd: string, baseURL: string) => ({
    ...baseEnv,
    DSH_TELEMETRY_MODE: "DISABLED",
    DEEPSEEK_API_KEY: "env-only-deepseek-key",
    DEEPSEEK_BASE_URL: `${baseURL}/v1`,
    PASEO_HARNESS_COMMANDCODE_CATALOG: "off",
    PASEO_HARNESS_EXPLABS_CATALOG: "off",
    PASEO_HARNESS_FIREWORKS_NEXUS_CATALOG: "off",
    PASEO_HARNESS_SAKURA_CATALOG: "off",
    PASEO_HARNESS_MISTRAL_VIBE_CATALOG: "off",
  });

  const openIsolated = async (
    session: Session,
    cwd: string,
    mode: string,
  ) => {
    await session.process.ready;
    session.send(
      {
        type: "session.open",
        requestId: "open",
        sessionId: "s",
        history: "skip",
        config: { cwd, env: {}, mcpServers: {}, settings: {}, persist: true, mode, model: "deepseek-official/deepseek-flash" },
      },
      CONTEXT,
    );
    await session.next("session.ready");
  };

  const promptIsolated = async (session: Session, id: string, text: string) => {
    session.send({
      type: "session.prompt",
      sessionId: "s",
      prompt: { clientMessageId: id, delivery: "auto", input: { type: "message", content: [{ type: "text", text }] } },
    });
    const result = await session.next("session.prompt_result", (event) => event.clientMessageId === id);
    return session.next("session.turn", (event) => event.turnId === (result.result as { turnId: string }).turnId && event.state !== "started", 90_000);
  };

  const waitFor = async (check: () => Promise<boolean>, message: string, timeoutMs = 20_000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await check()) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`timed out waiting for ${message}`);
  };

  const decompressZstdFrames = (buffer: Buffer): string => {
    const magic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
    const starts: number[] = [];
    for (let offset = 0; offset < buffer.length; ) {
      const found = buffer.indexOf(magic, offset);
      if (found < 0) break;
      starts.push(found);
      offset = found + magic.length;
    }
    return starts
      .map((start, index) => zstdDecompressSync(buffer.subarray(start, starts[index + 1] ?? buffer.length)).toString("utf8"))
      .join("");
  };

  test("injects auto memory and runs an opt-in extraction that saves a topic", async () => {
    const isolatedHome = await mkdtemp(join(tmpdir(), "ph-memory-e2e-home-"));
    const isolatedWork = await mkdtemp(join(tmpdir(), "ph-memory-e2e-work-"));
    const extractionResponse = {
      operations: [
        {
          op: "create",
          name: "feedback-testing",
          title: "Use a real database in tests",
          description: "Integration tests need a real database",
          type: "feedback",
          body: "Integration tests must hit a real database.\n\n**Why:** mocked tests missed a migration failure.\n**How to apply:** when adding database tests.",
        },
      ],
    };
    const memoryLlm = await startMockLlmServer({
      apiKey: "mock-key",
      sequence: ["success", "slow_success"],
      repeatLast: true,
      successText: JSON.stringify(extractionResponse),
      chunkSize: 4,
    });
    let session: Session | undefined;
    try {
      await provisionProfile({ home: isolatedHome, node, entry });
      await writeDeepSeekKey(isolatedHome);
      await mkdir(join(isolatedHome, "memory"), { recursive: true });
      await writeFile(
        join(isolatedHome, "memory", "settings.json"),
        `${JSON.stringify({ autoMemoryEnabled: true, autoExtractEnabled: true }, null, 2)}\n`,
      );
      const harness = HarnessProcess.spawn(
        { node, entry, home: isolatedHome },
        { role: "session", cwd: isolatedWork, env: isolatedEnv(isolatedHome, isolatedWork, memoryLlm.baseURL) },
      );
      session = new Session(harness);
      await openIsolated(session, isolatedWork, "workspace-write");
      const opened = session.events.find((event) => event.type === "session.opened") as
        | Extract<ProviderEvent, { type: "session.opened" }>
        | undefined;
      const dshSessionId = (opened?.persistence?.data as { dshSessionId?: string } | undefined)?.dshSessionId;
      expect(dshSessionId).toBeString();
      const state = await session.state((candidate) => candidate.memory?.projectKey !== undefined, 30_000);
      const project = await resolveMemoryProject(isolatedHome, isolatedWork);
      expect(state.memory?.projectKey).toBe(project.key);
      const done = await promptIsolated(session, "m1", "Remember that integration tests need a real database.");
      expect(done.state).toBe("completed");
      expect((await session.state((candidate) => candidate.memory?.extraction?.running === true, 30_000)).memory?.extraction?.running).toBe(true);
      await waitFor(
        async () => existsSync(join(project.projectDir, "feedback-testing.md")),
        "the extracted memory topic",
      );
      const topic = await readFile(join(project.projectDir, "feedback-testing.md"), "utf8");
      expect(topic).toContain('name: "feedback-testing"');
      expect(topic).toContain('type: "feedback"');
      expect(topic).toContain("Integration tests must hit a real database.");
      expect(await readFile(project.indexFile, "utf8")).toBe(
        "- [Use a real database in tests](feedback-testing.md) — Integration tests need a real database",
      );
      await waitFor(
        async () => {
          try {
            const state = JSON.parse(await readFile(project.stateFile, "utf8")) as { lastExtraction?: { outcome?: string; saved?: string[] } };
            return state.lastExtraction?.outcome === "saved" && state.lastExtraction.saved?.includes("feedback-testing") === true;
          } catch {
            return false;
          }
        },
        "the extraction state record",
      );
      const savedState = await session.state(
        (candidate) =>
          candidate.memory?.extraction?.running === false &&
          candidate.memory.extraction.last?.outcome === "saved" &&
          candidate.memory.extraction.last.saved?.includes("feedback-testing") === true,
        30_000,
      );
      expect(savedState.memory?.extraction?.error).toBeUndefined();
      expect(memoryLlm.requests.length).toBeGreaterThanOrEqual(2);
      // An auxiliary call belongs to the same session as the turn it examines, so providers that
      // route by session (DeepSeek, OpenCode Go) receive its id.
      const extractionRequests = memoryLlm.requests.filter((request) => JSON.stringify(request.body).includes("## Recent completed turn"));
      expect(extractionRequests.length).toBeGreaterThanOrEqual(1);
      for (const request of extractionRequests) {
        expect(request.headers["x-deepseek-harness-session-id"]).toBe(dshSessionId);
      }
      const firstRequest = JSON.stringify(memoryLlm.requests[0]!.body);
      expect(firstRequest).toContain("Auto memory");
      expect(firstRequest).toContain("memory_read");
      expect(firstRequest).toContain("memory_save");
      expect(memoryLlm.requests[0]!.attempt).toBe(1);
      session.send({ type: "session.close", requestId: "close-memory", sessionId: "s" });
      await session.next("request.completed", (event) => event.requestId === "close-memory", 60_000);
      await session.process.close();
      session = undefined;
      const sessionRoot = join(isolatedHome, "sessions");
      await waitFor(async () => existsSync(sessionRoot), "the persisted session log");
      const logs = (await readdir(sessionRoot, { recursive: true })).filter((path) => path.endsWith(".jsonl.zstd"));
      expect(logs.length).toBeGreaterThan(0);
      const text = decompressZstdFrames(await readFile(join(sessionRoot, logs[0]!)));
      expect(text).toContain("plugin:paseo-memory/extraction-request");
      expect(text).toContain("plugin:paseo-memory/extraction-result");
    } finally {
      await session?.process.close().catch(() => {});
      await memoryLlm.close();
      await rm(isolatedHome, { recursive: true, force: true });
      await rm(isolatedWork, { recursive: true, force: true });
    }
  }, 240_000);

  test("reports a failed auto memory extraction in session state", async () => {
    const isolatedHome = await mkdtemp(join(tmpdir(), "ph-memory-fail-home-"));
    const isolatedWork = await mkdtemp(join(tmpdir(), "ph-memory-fail-work-"));
    const failLlm = await startMockLlmServer({
      apiKey: "mock-key",
      sequence: ["success", "success"],
      repeatLast: true,
      successText: "This is not valid JSON.",
      chunkSize: 64,
      chunkDelayMs: 5,
    });
    let session: Session | undefined;
    try {
      await provisionProfile({ home: isolatedHome, node, entry });
      await writeDeepSeekKey(isolatedHome);
      await mkdir(join(isolatedHome, "memory"), { recursive: true });
      await writeFile(
        join(isolatedHome, "memory", "settings.json"),
        `${JSON.stringify({ autoMemoryEnabled: true, autoExtractEnabled: true }, null, 2)}\n`,
      );
      const harness = HarnessProcess.spawn(
        { node, entry, home: isolatedHome },
        { role: "session", cwd: isolatedWork, env: isolatedEnv(isolatedHome, isolatedWork, failLlm.baseURL) },
      );
      session = new Session(harness);
      await openIsolated(session, isolatedWork, "workspace-write");
      expect((await promptIsolated(session, "m1", "Remember this if you can.")).state).toBe("completed");
      const failed = await session.state(
        (candidate) => candidate.memory?.extraction?.running === false && candidate.memory.extraction.error !== undefined,
        60_000,
      );
      expect(failed.memory?.extraction?.last?.outcome).toBe("error");
      expect(failed.memory?.extraction?.error).toMatch(/not valid JSON|extraction response/iu);
      expect(failed.memory?.extraction?.last?.attempts).toBe(2);
      expect(failed.memory?.extraction?.last?.finish).toBe("stop");
      expect(failed.memory?.extraction?.last?.droppedTurns).toBeUndefined();

      // The failed turn stays pending and is retried with the next completed turn. After a
      // second failed run for the same cursor range, the range is discarded and recorded.
      expect((await promptIsolated(session, "m2", "Remember this as well.")).state).toBe("completed");
      const dropped = await session.state(
        (candidate) =>
          candidate.memory?.extraction?.running === false &&
          candidate.memory.extraction.last?.droppedTurns?.from === 1 &&
          candidate.memory.extraction.last?.droppedTurns?.to === 2,
        60_000,
      );
      expect(dropped.memory?.extraction?.last?.outcome).toBe("error");
      expect(dropped.memory?.extraction?.last?.attempts).toBe(2);
      await session.process.close();
      session = undefined;
    } finally {
      await session?.process.close().catch(() => {});
      await failLlm.close();
      await rm(isolatedHome, { recursive: true, force: true });
      await rm(isolatedWork, { recursive: true, force: true });
    }
  }, 240_000);

  test("retries a max-tokens extraction once and applies its edit operation", async () => {
    const isolatedHome = await mkdtemp(join(tmpdir(), "ph-memory-max-tokens-home-"));
    const isolatedWork = await mkdtemp(join(tmpdir(), "ph-memory-max-tokens-work-"));
    const editResponse = {
      operations: [
        {
          op: "edit",
          name: "feedback-testing",
          edits: [{ old_text: "mocked tests missed a migration failure", new_text: "stub tests missed a migration failure" }],
        },
      ],
    };
    const maxTokensLlm = await startMockLlmServer({
      apiKey: "mock-key",
      sequence: ["success", "max_tokens", "success"],
      repeatLast: true,
      successText: JSON.stringify(editResponse),
      chunkSize: 8,
    });
    let session: Session | undefined;
    try {
      await provisionProfile({ home: isolatedHome, node, entry });
      await writeDeepSeekKey(isolatedHome);
      await mkdir(join(isolatedHome, "memory"), { recursive: true });
      await writeFile(
        join(isolatedHome, "memory", "settings.json"),
        `${JSON.stringify({ autoMemoryEnabled: true, autoExtractEnabled: true }, null, 2)}\n`,
      );
      const harness = HarnessProcess.spawn(
        { node, entry, home: isolatedHome },
        { role: "session", cwd: isolatedWork, env: isolatedEnv(isolatedHome, isolatedWork, maxTokensLlm.baseURL) },
      );
      session = new Session(harness);
      await openIsolated(session, isolatedWork, "workspace-write");
      const project = await resolveMemoryProject(isolatedHome, isolatedWork);
      await saveMemoryTopic(project, {
        name: "feedback-testing",
        title: "Use a real database",
        description: "Integration tests need a real database",
        type: "feedback",
        body: "Integration tests need a real database.\n\n**Why:** mocked tests missed a migration failure.",
        expectedVersion: null,
      });
      expect((await promptIsolated(session, "m1", "Remember that tests use a real database.")).state).toBe("completed");
      const saved = await session.state(
        (candidate) =>
          candidate.memory?.extraction?.running === false &&
          candidate.memory.extraction.last?.outcome === "saved",
        60_000,
      );
      expect(saved.memory?.extraction?.last?.attempts).toBe(2);
      expect(saved.memory?.extraction?.last?.finish).toBe("stop");
      expect((await readMemoryTopic(project, "feedback-testing")).body).toContain("stub tests missed a migration failure");
      const extractionRequests = maxTokensLlm.requests.filter((request) =>
        JSON.stringify(request.body).includes("## Recent completed turns"),
      );
      expect(extractionRequests).toHaveLength(2);
      expect(JSON.stringify(extractionRequests[0]!.body)).not.toContain("previous answer could not be used");
      expect(JSON.stringify(extractionRequests[1]!.body)).toContain("previous answer could not be used");
      session.send({ type: "session.close", requestId: "close-max-tokens", sessionId: "s" });
      await session.next("request.completed", (event) => event.requestId === "close-max-tokens", 60_000);
      await session.process.close();
      session = undefined;
      const sessionRoot = join(isolatedHome, "sessions");
      const logs = (await readdir(sessionRoot, { recursive: true })).filter((path) => path.endsWith(".jsonl.zstd"));
      const text = decompressZstdFrames(await readFile(join(sessionRoot, logs[0]!)));
      const records = text
        .split("\n")
        .filter((line) => line.includes("plugin:paseo-memory/extraction-result"))
        .map((line) => JSON.parse(line) as { type?: string; data?: Record<string, unknown> });
      const results = records.filter((record) => record.type === "plugin:paseo-memory/extraction-result");
      expect(results).toHaveLength(2);
      expect(results[0]!.data?.finish).toBe("max-tokens");
      expect(String(results[0]!.data?.responseText ?? "")).toContain("mocked tests");
      expect(results[0]!.data?.usage).toBeDefined();
      expect(results[1]!.data?.ok).toBe(true);
    } finally {
      await session?.process.close().catch(() => {});
      await maxTokensLlm.close();
      await rm(isolatedHome, { recursive: true, force: true });
      await rm(isolatedWork, { recursive: true, force: true });
    }
  }, 240_000);

  test("reports a conflicting auto memory extraction in session state", async () => {
    const isolatedHome = await mkdtemp(join(tmpdir(), "ph-memory-conflict-home-"));
    const isolatedWork = await mkdtemp(join(tmpdir(), "ph-memory-conflict-work-"));
    const response = {
      operations: [
        {
          op: "edit",
          name: "feedback-testing",
          edits: [{ old_text: "mocked tests", new_text: "stub tests" }],
        },
      ],
    };
    const conflictLlm = await startMockLlmServer({
      apiKey: "mock-key",
      sequence: ["success", "slow_success"],
      repeatLast: true,
      successText: JSON.stringify(response),
      chunkSize: 8,
      chunkDelayMs: 25,
    });
    let session: Session | undefined;
    try {
      await provisionProfile({ home: isolatedHome, node, entry });
      await writeDeepSeekKey(isolatedHome);
      await mkdir(join(isolatedHome, "memory"), { recursive: true });
      await writeFile(
        join(isolatedHome, "memory", "settings.json"),
        `${JSON.stringify({ autoMemoryEnabled: true, autoExtractEnabled: true }, null, 2)}\n`,
      );
      const harness = HarnessProcess.spawn(
        { node, entry, home: isolatedHome },
        { role: "session", cwd: isolatedWork, env: isolatedEnv(isolatedHome, isolatedWork, conflictLlm.baseURL) },
      );
      session = new Session(harness);
      await openIsolated(session, isolatedWork, "workspace-write");
      const project = await resolveMemoryProject(isolatedHome, isolatedWork);
      await saveMemoryTopic(project, {
        name: "feedback-testing",
        title: "Use a real database",
        description: "Integration tests need a real database",
        type: "feedback",
        body: "Integration tests need a real database.\n\n**Why:** mocked tests missed a migration failure.",
        expectedVersion: null,
      });
      expect((await promptIsolated(session, "m1", "Remember that we use a real database.")).state).toBe("completed");
      await session.state((candidate) => candidate.memory?.extraction?.running === true, 30_000);
      const before = await readMemoryTopic(project, "feedback-testing");
      await saveMemoryTopic(project, {
        name: "feedback-testing",
        title: before.title ?? "Use a real database",
        description: "Changed while extraction was running",
        type: "feedback",
        body: before.body,
        expectedVersion: before.version,
      });
      const conflict = await session.state(
        (candidate) =>
          candidate.memory?.extraction?.running === false &&
          candidate.memory.extraction.last?.outcome === "skipped" &&
          candidate.memory.extraction.last.message === MEMORY_EXTRACTION_CONFLICT_MESSAGE,
        60_000,
      );
      expect(conflict.memory?.extraction?.error).toBe(MEMORY_EXTRACTION_CONFLICT_MESSAGE);
      await session.process.close();
      session = undefined;
    } finally {
      await session?.process.close().catch(() => {});
      await conflictLlm.close();
      await rm(isolatedHome, { recursive: true, force: true });
      await rm(isolatedWork, { recursive: true, force: true });
    }
  }, 240_000);

  test("saves a memory through a tool without an extra sandbox root and refuses it in Read Only mode", async () => {
    const isolatedHome = await mkdtemp(join(tmpdir(), "ph-memory-tool-home-"));
    const isolatedWork = await mkdtemp(join(tmpdir(), "ph-memory-tool-work-"));
    const args = {
      name: "user-role",
      title: "Backend engineer",
      description: "The user works on backend services",
      type: "user",
      body: "The user works on backend services.",
    };
    const toolLlm = await startMockLlmServer({
      apiKey: "mock-key",
      sequence: ["tool_call_success", "success", "tool_call_success", "success"],
      repeatLast: true,
      successText: "Saved.",
      toolName: "memory_save",
      toolArguments: JSON.stringify(args),
      chunkSize: 4,
    });
    let session: Session | undefined;
    try {
      await provisionProfile({ home: isolatedHome, node, entry });
      await writeDeepSeekKey(isolatedHome);
      const harness = HarnessProcess.spawn(
        { node, entry, home: isolatedHome },
        { role: "session", cwd: isolatedWork, env: isolatedEnv(isolatedHome, isolatedWork, toolLlm.baseURL) },
      );
      session = new Session(harness);
      await openIsolated(session, isolatedWork, "workspace-write");
      const project = await resolveMemoryProject(isolatedHome, isolatedWork);
      expect((await promptIsolated(session, "m1", "Remember that I work on backend services.")).state).toBe("completed");
      await waitFor(async () => existsSync(join(project.projectDir, "user-role.md")), "the tool-created memory");
      expect(await readFile(join(project.projectDir, "user-role.md"), "utf8")).toContain("The user works on backend services.");
      expect(session.events.some((event) => event.type === "session.permission")).toBe(false);
      await session.process.close();
      session = undefined;

      const readOnlyWork = await mkdtemp(join(tmpdir(), "ph-memory-readonly-work-"));
      try {
        await provisionProfile({ home: isolatedHome, node, entry });
        const readOnlyHarness = HarnessProcess.spawn(
          { node, entry, home: isolatedHome },
          { role: "session", cwd: readOnlyWork, env: isolatedEnv(isolatedHome, readOnlyWork, toolLlm.baseURL) },
        );
        const readOnly = new Session(readOnlyHarness);
        await openIsolated(readOnly, readOnlyWork, "read-only");
        expect((await promptIsolated(readOnly, "m2", "Try to save this memory.")).state).toBe("completed");
        const readOnlyProject = await resolveMemoryProject(isolatedHome, readOnlyWork);
        expect(existsSync(join(readOnlyProject.projectDir, "user-role.md"))).toBe(false);
        await readOnly.process.close();
      } finally {
        await rm(readOnlyWork, { recursive: true, force: true });
      }

      const askWork = await mkdtemp(join(tmpdir(), "ph-memory-ask-work-"));
      const askLlm = await startMockLlmServer({
        apiKey: "mock-key",
        sequence: ["tool_call_success", "success"],
        repeatLast: true,
        successText: "Saved.",
        toolName: "memory_save",
        toolArguments: JSON.stringify(args),
        chunkSize: 4,
      });
      try {
        await provisionProfile({ home: isolatedHome, node, entry });
        const askHarness = HarnessProcess.spawn(
          { node, entry, home: isolatedHome },
          { role: "session", cwd: askWork, env: isolatedEnv(isolatedHome, askWork, askLlm.baseURL) },
        );
        const ask = new Session(askHarness);
        await openIsolated(ask, askWork, "ask");
        const pending = promptIsolated(ask, "m3", "Remember that I work on backend services.");
        const permission = await ask.next("session.permission", (event) => event.request.kind === "tool" && event.request.name === "memory_save", 60_000);
        expect(permission.request.kind).toBe("tool");
        ask.send({
          type: "session.permission",
          sessionId: "s",
          permissionId: permission.request.id,
          response: { behavior: "allow", selectedActionId: "allow_once" },
        });
        expect((await pending).state).toBe("completed");
        const askProject = await resolveMemoryProject(isolatedHome, askWork);
        await waitFor(async () => existsSync(join(askProject.projectDir, "user-role.md")), "the Ask-approved memory");
        await ask.process.close();
      } finally {
        await askLlm.close();
        await rm(askWork, { recursive: true, force: true });
      }
    } finally {
      await session?.process.close().catch(() => {});
      await toolLlm.close();
      await rm(isolatedHome, { recursive: true, force: true });
      await rm(isolatedWork, { recursive: true, force: true });
    }
  }, 240_000);
});
