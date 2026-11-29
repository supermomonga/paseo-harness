import { describe, expect, test } from "bun:test";
import { parseRouteId, reasoningEffortOf, routeId } from "./catalog.js";
import { promptText } from "./content.js";
import { rewindBoundary } from "./rewind.js";
import { modeById, MODES, PLAN_CONTROL, PLAN_OPTION, READ_ONLY_TOOLS } from "./modes.js";
import { allowKey, permissionDescription } from "./permissions.js";
import { ChildDirectory, childName, settledNoticeText } from "./subagent-tools.js";
import { contentText, parseArguments, toolDetail } from "./tool-detail.js";

describe("routes", () => {
  test("round-trip through Paseo model IDs, keeping slashes in the model", () => {
    expect(routeId({ provider: "openrouter", model: "anthropic/claude" })).toBe("openrouter/anthropic/claude");
    expect(parseRouteId("openrouter/anthropic/claude")).toEqual({ provider: "openrouter", model: "anthropic/claude" });
    expect(parseRouteId("no-slash")).toBeUndefined();
    expect(parseRouteId("/x")).toBeUndefined();
  });
  test("the default thinking option means the model's own effort", () => {
    expect(reasoningEffortOf("default")).toBeUndefined();
    expect(reasoningEffortOf("high")).toBe("high" as never);
  });
});

describe("modes", () => {
  test("three permission modes, with plan mode as a separate toggle", () => {
    expect(MODES.map((mode) => mode.id)).toEqual(["ask", "auto", "auto-review", "full-access"]);
    expect(MODES.filter((mode) => mode.mode.isUnattended).map((mode) => mode.id)).toEqual(["full-access"]);
    expect(modeById("plan")).toBeUndefined();
    expect(PLAN_CONTROL).toMatchObject({ type: "toggle", key: PLAN_OPTION, defaultValue: false });
    expect(READ_ONLY_TOOLS.has("bash")).toBe(false);
  });
});

describe("tool cards", () => {
  test("shell commands carry the exit code", () => {
    expect(toolDetail("bash", { command: "ls", workdir: "/tmp" }, "a\n[exit code: 2]")).toEqual({
      type: "shell",
      command: "ls",
      cwd: "/tmp",
      output: "a\n[exit code: 2]",
      exitCode: 2,
    });
  });
  test("edits, searches, fetches, plans, and unknown tools", () => {
    expect(toolDetail("edit", { file_path: "a.ts", old_string: "x", new_string: "y" })).toMatchObject({ type: "edit", oldString: "x", newString: "y" });
    expect(toolDetail("web_search", { queries: ["a", "b"] })).toMatchObject({ type: "search", query: "a; b", toolName: "web_search" });
    expect(toolDetail("web_fetch", { url: "https://x" }, "body")).toMatchObject({ type: "fetch", url: "https://x", result: "body" });
    expect(toolDetail("exit_plan_mode", { plan: "# Plan" })).toEqual({ type: "plan", text: "# Plan" });
    expect(toolDetail("mcp__paseo__list_agents", { a: 1 }, "out")).toEqual({ type: "unknown", input: { a: 1 }, output: "out" });
  });
  test("arguments and content", () => {
    expect(parseArguments('{"a":1}')).toEqual({ a: 1 });
    expect(parseArguments("[1]")).toEqual({});
    expect(parseArguments("{oops")).toEqual({});
    expect(contentText([{ type: "text", text: "a" }, { type: "image" }, { type: "text", text: "b" }])).toBe("a\n[image]\nb");
  });
});

describe("permissions", () => {
  test("approval cards describe the call, not the tool name again", () => {
    expect(permissionDescription("bash", { command: "ls", description: "List files" }, "Run bash")).toBe("List files");
    expect(permissionDescription("edit", { file_path: "a" }, "Run edit")).toBeUndefined();
    expect(permissionDescription("bash", { command: "rm -rf x" }, "Needs to write outside the workspace")).toBe("Needs to write outside the workspace");
    expect(permissionDescription("bash", { command: "rm x", description: "Delete x" }, "Auto review denied this call: not authorized")).toBe(
      "Auto review denied this call: not authorized\nDelete x",
    );
  });
  test("shell approvals are remembered per exact command, other tools per name", () => {
    expect(allowKey("bash", { command: "npm test" })).toBe("bash\u0000npm test");
    expect(allowKey("write", { file_path: "a" })).toBe("write");
  });
});

describe("subagent names", () => {
  test("derive a unique name from the description", () => {
    expect(childName(undefined, "Check the README!", new Set())).toBe("check-the-readme");
    expect(childName(undefined, "Check the README", new Set(["check-the-readme"]))).toBe("check-the-readme-2");
    expect(childName(undefined, "123", new Set())).toBe("agent");
    expect(childName(undefined, "Lead", new Set())).toBe("lead-2");
  });
  test("parallel creations reserve distinct names", () => {
    const directory = new ChildDirectory();
    const first = directory.reserve(undefined, "Read files parallel child 1");
    const second = directory.reserve(undefined, "Read files parallel child 2");
    expect(first).toBe("read-files-parallel-child-1");
    expect(second).toBe("read-files-parallel-child-2");
    const third = directory.reserve(undefined, "A very long description that goes on and on");
    const fourth = directory.reserve(undefined, "A very long description that goes on and on");
    expect(third).not.toBe(fourth);
    expect(fourth.length).toBeLessThanOrEqual(32);
  });
  test("reject invalid or taken names", () => {
    expect(() => childName("Bad Name", "x", new Set())).toThrow();
    expect(() => childName("lead", "x", new Set())).toThrow();
    expect(() => childName("taken", "x", new Set(["taken"]))).toThrow();
    expect(childName("reviewer", "x", new Set())).toBe("reviewer");
  });
  test("completion notices read like dsh's", () => {
    expect(settledNoticeText({ childId: "1", name: "r", label: "R", outcome: "finished", message: "ok" })).toContain("Its closing message:\nok");
    expect(settledNoticeText({ childId: "1", name: "r", label: "R", outcome: "failed", error: "boom" })).toBe("Background subagent r failed: boom");
  });
});

describe("prompt text", () => {
  test("summarizes attachments", () => {
    expect(
      promptText([
        { type: "text", text: "hi" },
        { type: "image", data: "", mimeType: "image/png" },
        { type: "github_pr", mimeType: "application/github-pr", number: 1, title: "Fix", url: "u" },
      ]),
    ).toBe("hi\n[image]\n[github pr: Fix]");
  });
});

describe("rewindBoundary", () => {
  const user = (seq: number, id: string, kind = "user") => ({ type: "user/message", seq, data: { id, source: { kind } } });
  const event = (seq: number, type: string) => ({ type, seq, data: {} });
  const events = [
    event(0, "request/header"),
    event(1, "turn/start"),
    user(2, "first"),
    user(3, "queued"),
    event(4, "assistant/message"),
    user(5, "steered"),
    event(6, "assistant/message"),
    event(7, "turn/end"),
    event(8, "turn/start"),
    user(9, "context", "time-context"),
    user(10, "second"),
  ];

  test("drops the whole turn a message started", () => {
    expect(rewindBoundary(events, "first")).toBe(0);
    expect(rewindBoundary(events, "second")).toBe(7);
  });

  test("keeps what came before a steered or queued message", () => {
    expect(rewindBoundary(events, "steered")).toBe(4);
    expect(rewindBoundary(events, "queued")).toBe(2);
  });

  test("rejects a message the session does not have", () => {
    expect(() => rewindBoundary(events, "missing")).toThrow();
  });
});

describe("OpenCode Go usage", () => {
  test("reads the three limits from the usage endpoint's answer", async () => {
    const { openCodeGoWindows } = await import("./quota.js");
    const windows = openCodeGoWindows({
      usage: {
        rolling: { status: "ok", percent: 30, resetsAt: "2026-11-21T15:00:00.000Z" },
        weekly: { status: "rate-limited", percent: 100, resetsAt: "2026-11-23T00:00:00.000Z" },
        monthly: { status: "ok", percent: 50, resetsAt: "2026-12-01T00:00:00.000Z" },
      },
    });
    expect(windows.map((window) => [window.id, window.shortLabel, window.usedPct, window.limited])).toEqual([
      ["rolling", "5h", 30, false],
      ["weekly", "wk", 100, true],
      ["monthly", "mo", 50, false],
    ]);
    expect(() => openCodeGoWindows({ error: "x" })).toThrow();
  });
});

describe("Command Code", () => {
  const client = {
    refreshAfterSeconds: 600,
    data: [
      { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", context_length: 1000000, inputModalities: ["text", "image"], reasoningEfforts: ["low", "high", "max"], maxOutputTokens: null, zdr: true, hidden: false, display: { label: "Claude Sonnet 5.5" }, pricing: { inputCost: 2, outputCost: 10, cacheReadCost: 0.1, cacheWriteCost: 2.5 } },
      { id: "deepseek/deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", context_length: 1000000, inputModalities: ["text", "image"], reasoningEfforts: ["off", "low", "high", "max"], maxOutputTokens: 384000, zdr: true },
      { id: "minimax/minimax-m3-free", name: "MiniMax M3 Free", context_length: 200000, inputModalities: ["text"], reasoningEfforts: [], zdr: false },
      { id: "secret/hidden", name: "Hidden", context_length: 1000, zdr: true, hidden: true },
    ],
  };
  const plain = { data: [{ id: "deepseek/deepseek-v4.1-flash", supported_endpoints: ["/chat/completions", "/responses"] }] };

  test("reads Command Code's client catalog", async () => {
    const { parseCatalog } = await import("./commandcode.js");
    const catalog = parseCatalog(client, plain, 1);
    expect(catalog.refreshAfterSeconds).toBe(600);
    expect(catalog.models.map((model) => [model.id, model.zdr, model.hidden])).toEqual([
      ["claude-sonnet-5-5", true, false],
      ["deepseek/deepseek-v4.1-flash", true, false],
      ["minimax/minimax-m3-free", false, false],
      ["secret/hidden", true, true],
    ]);
    expect(catalog.models[1]?.endpoints).toEqual(["/chat/completions", "/responses"]);
  });

  test("builds pi-ai models with the wire, levels, and ZDR header each needs", async () => {
    const { parseCatalog, routeModels, thinkingLevelMap } = await import("./commandcode.js");
    const catalog = parseCatalog(client, plain, 1);
    const models = routeModels(catalog, { zdr: true, zdrOnly: false });
    expect(models.map((model) => [model.id, model.api, model.baseUrl, model.headers?.["x-cmd-zdr"]])).toEqual([
      ["claude-sonnet-5-5", "anthropic-messages", "https://api.commandcode.ai/provider", "1"],
      ["deepseek/deepseek-v4.1-flash", "openai-completions", "https://api.commandcode.ai/provider/v1", "1"],
      ["minimax/minimax-m3-free", "openai-completions", "https://api.commandcode.ai/provider/v1", undefined],
    ]);
    expect(models[1]).toMatchObject({ reasoning: true, maxTokens: 384000, input: ["text", "image"] });
    expect(models[2]).toMatchObject({ reasoning: false, maxTokens: 65536 });
    expect(thinkingLevelMap(["off", "low", "high"])).toEqual({ minimal: null, low: "low", medium: null, high: "high", xhigh: null, max: null });
    expect(routeModels(catalog, { zdr: true, zdrOnly: true }).map((model) => model.id)).toEqual(["claude-sonnet-5-5", "deepseek/deepseek-v4.1-flash"]);
    expect(routeModels(catalog, { zdr: false, zdrOnly: false }).every((model) => model.headers === undefined)).toBe(true);
  });

  test("reads usage windows, credits, and the plan", async () => {
    const { commandCodeUsage } = await import("./quota.js");
    const usage = commandCodeUsage(
      {
        credits: { monthlyCredits: 12.5, purchasedCredits: 5, freeCredits: 0.5 },
        windowLimits: { fiveHour: { used: 30, cap: 120, resetAt: 1795999999 }, weekly: { used: 0, cap: 0, resetAt: 0 } },
      },
      { data: { planId: "individual-goat", status: "active" } },
    );
    expect(usage.planLabel).toBe("GOAT");
    expect(usage.balances).toEqual([{ id: "credits", label: "Credits", remaining: 18, unit: "usd" }]);
    expect(usage.windows).toEqual([{ id: "rolling", label: "5-hour limit", shortLabel: "5h", durationSeconds: 18000, usedPct: 25, limited: false, resetsAt: new Date(1795999999000).toISOString() }]);
  });
});
