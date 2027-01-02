import { describe, expect, test } from "bun:test";
import { defaultRoute, parseRouteId, reasoningEffortOf, routeId } from "./catalog.js";
import { normalizeRouter } from "./router-settings.js";
import { promptText, toDshContent } from "./content.js";
import { rewindBoundary } from "./rewind.js";
import { MODE_ICONS, modeById, MODES, PLAN_CONTROL, PLAN_OPTION, READ_ONLY_TOOLS } from "./modes.js";
import { mcpToolIdentity } from "./mcp-tool.js";
import { allowKey, isAddedTool, isPreapprovedMcpTool, permissionDescription } from "./permissions.js";
import { ChildDirectory, childName, profileParameter, settledNoticeText } from "./subagent-tools.js";
import { contentText, parseArguments, toolDetail } from "./tool-detail.js";
import { toolJobsNoticeItem } from "./tool-jobs-notice.js";
import { jobSummary } from "./jobs.js";
import { formatTokensPerSecond } from "../../provider/shared/format.js";
import { tokensPerSecond } from "./session.js";
import type { ProviderContent } from "@getpaseo/plugin/server/provider";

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
  test("the default model is dsh's own, the Router that hides it, or the first model that is not a Router (ADR 36)", () => {
    const listed = (...ids: string[]) => ids.map((id) => ({ model: { id, label: id } }));
    const goat = { provider: "commandcode", model: "deepseek/deepseek-v4.1-flash" };
    const hidden = new Map([["commandcode/deepseek/deepseek-v4.1-flash", "router/flash"]]);
    expect(defaultRoute(listed("router/flash", "commandcode/deepseek/deepseek-v4.1-flash"), goat)).toBe("commandcode/deepseek/deepseek-v4.1-flash");
    expect(defaultRoute(listed("router/other", "router/flash", "opencode-go/glm-5.3-flash"), goat, hidden)).toBe("router/flash");
    expect(defaultRoute(listed("router/other", "opencode-go/glm-5.3-flash"), goat, hidden)).toBe("opencode-go/glm-5.3-flash");
    expect(defaultRoute(listed("router/other"), goat, hidden)).toBe("router/other");
  });
  test("a saved Router names hideRoutes only when it is on", () => {
    const base = { id: "flash", name: " Flash ", returnTo: "request", routes: [{ provider: "opencode-go", model: "glm-5.3-flash" }] };
    expect(normalizeRouter(base)).toEqual({ id: "flash", name: "Flash", returnTo: "request", routes: [{ provider: "opencode-go", model: "glm-5.3-flash", enabled: true, effort: "default" }] });
    expect(normalizeRouter({ ...base, hideRoutes: false })).not.toHaveProperty("hideRoutes");
    expect(normalizeRouter({ ...base, hideRoutes: true }).hideRoutes).toBe(true);
  });
});

describe("modes", () => {
  test("dsh Web's permission modes in its order, with Ask, and plan mode as a separate toggle", () => {
    expect(MODES.map((mode) => mode.id)).toEqual(["read-only", "workspace-write", "ask", "full-access", "auto-review"]);
    expect(MODES.map((mode) => mode.mode.label)).toEqual(["Read Only", "Workspace Write", "Ask", "Full access", "Auto review"]);
    expect(MODES.map((mode) => mode.preset)).toEqual(["read-only", "workspace-write", "workspace-write", "danger-full-access", "auto"]);
    expect(MODES.every((mode) => MODE_ICONS.has(mode.mode.icon ?? ""))).toBe(true);
    expect(MODES.map((mode) => mode.mode.colorTier)).toEqual(["safe", "moderate", "safe", "dangerous", "moderate"]);
    expect(MODES.map((mode) => mode.mode.permissionTier)).toEqual(["safe", "moderate", "safe", "dangerous", "dangerous"]);
    // Agents saved by earlier releases keep working.
    expect(modeById("auto")?.id).toBe("workspace-write");
    expect(modeById("plan")?.id).toBe("ask");
    expect(modeById("nope")).toBeUndefined();
    expect(MODES.filter((mode) => mode.mode.isUnattended).map((mode) => mode.id)).toEqual(["full-access"]);
    expect(PLAN_CONTROL).toMatchObject({ type: "toggle", key: PLAN_OPTION, defaultValue: false });
    expect(READ_ONLY_TOOLS.has("bash")).toBe(false);
  });
});

describe("session metrics", () => {
  test("formats decode speed like dsh Web, with grouped digits", () => {
    expect(formatTokensPerSecond(20.4)).toBe("20");
    expect(formatTokensPerSecond(1585)).toBe("1,585");
    expect(formatTokensPerSecond(1000)).toBe("1,000");
    expect(formatTokensPerSecond(999.6)).toBe("1,000");
    expect(formatTokensPerSecond(9.94)).toBe("9.9");
    expect(formatTokensPerSecond(0)).toBe("0");
    expect(formatTokensPerSecond(-1)).toBe("0");
  });
  test("computes tok/s from dsh's decode totals and rejects empty timing", () => {
    expect(tokensPerSecond(60, 3000)).toBe(20);
    expect(tokensPerSecond(0, 1000)).toBe(0);
    expect(tokensPerSecond(10, 0)).toBeUndefined();
    expect(tokensPerSecond(-1, 1000)).toBeUndefined();
  });
});

describe("background jobs", () => {
  test("keeps a producer's description for the Jobs panel heading, falling back to the label when blank", () => {
    const view = {
      id: "bash-1",
      kind: "bash",
      label: "sleep 3; echo done",
      description: "Wait for the build",
      status: "running",
      startedAt: 10,
      output: { total: 0 },
    };
    expect(jobSummary(view as never)).toMatchObject({ label: "sleep 3; echo done", description: "Wait for the build" });
    expect(jobSummary({ ...view, description: "   " } as never)).not.toHaveProperty("description");
    expect(jobSummary({ ...view, description: undefined } as never)).not.toHaveProperty("description");
  });
});

describe("tool cards", () => {
  test("shell commands carry the exit code, with or without a description", () => {
    expect(toolDetail("bash", { command: "ls", workdir: "/tmp" }, "a\n[exit code: 2]")).toEqual({
      type: "shell",
      command: "ls",
      cwd: "/tmp",
      output: "a\n[exit code: 2]",
      exitCode: 2,
    });
    expect(toolDetail("bash", { command: "ls" })).toEqual({ type: "shell", command: "ls" });
    expect(toolDetail("pwsh", { command: "Get-ChildItem" })).toEqual({ type: "shell", command: "Get-ChildItem" });
  });
  test("promoted shell results do not invent an exit code", () => {
    const promoted = "partial output\n[still running after 30000ms; moved to background job bash-0123456789abcdef]";
    expect(toolDetail("bash", { command: "sleep 30" }, promoted)).toEqual({
      type: "shell",
      command: "sleep 30",
      output: promoted,
    });
    expect(toolDetail("pwsh", { command: "Start-Sleep 30" }, promoted)).toEqual({
      type: "shell",
      command: "Start-Sleep 30",
      output: promoted,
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

describe("background job notices", () => {
  const text = "background job bash-0123456789abcdef (bash: sleep 2; echo hi) finished [status: completed, exit code: 0]. Output:\nhi\n";
  test("renders a completion as a synthetic tool call, not a notification", () => {
    expect(
      toolJobsNoticeItem({
        seq: 7,
        messageId: "m1",
        summary: "bash sleep 2; echo hi [status: completed, exit code: 0]",
        text,
      }),
    ).toEqual({
      id: "notice:7",
      type: "tool_call",
      callId: "tool-jobs:m1",
      name: "background_job",
      status: "completed",
      error: null,
      detail: { type: "plain_text", label: "Completed", icon: "square_terminal", text: text.trim() },
      metadata: {
        synthetic: true,
        source: "dsh_tool_jobs",
        status: "completed",
        jobId: "bash-0123456789abcdef",
        kind: "bash",
        exitCode: 0,
      },
    });
  });
  test("renders a pwsh completion as a background job", () => {
    const pwshText = "background job pwsh-0123456789abcdef (pwsh: Get-ChildItem) finished [status: completed, exit code: 0]. Output:\nname\n";
    expect(
      toolJobsNoticeItem({
        seq: 8,
        messageId: "m7",
        summary: "pwsh Get-ChildItem [status: completed, exit code: 0]",
        text: pwshText,
      }),
    ).toMatchObject({
      type: "tool_call",
      name: "background_job",
      status: "completed",
      error: null,
      detail: { type: "plain_text", label: "Completed", icon: "square_terminal", text: pwshText.trim() },
      metadata: {
        synthetic: true,
        source: "dsh_tool_jobs",
        status: "completed",
        jobId: "pwsh-0123456789abcdef",
        kind: "pwsh",
        exitCode: 0,
      },
    });
  });
  test("keeps dsh's status semantics: nonzero exit completes, killed stops, failed errors", () => {
    const nonzero = toolJobsNoticeItem({
      seq: 1,
      messageId: "m2",
      summary: "bash false [status: completed, exit code: 1]",
      text: "background job bash-1 (bash: false) finished [status: completed, exit code: 1]. Output:",
    });
    expect(nonzero).toMatchObject({ status: "completed", detail: { label: "Completed" }, metadata: { exitCode: 1 }, error: null });
    const killed = toolJobsNoticeItem({
      seq: 2,
      messageId: "m3",
      summary: "bash sleep 9 [status: killed, signal: TERM]",
      text: "background job bash-aaaa (bash: sleep 9) finished [status: killed, signal: TERM]. No new output.",
    });
    expect(killed).toMatchObject({ status: "canceled", detail: { label: "Stopped" }, metadata: { status: "killed", jobId: "bash-aaaa" }, error: null });
    const failed = toolJobsNoticeItem({
      seq: 3,
      messageId: "m4",
      summary: "bash ls [status: failed, host lost]",
      text: "background job bash-bbbb (bash: ls) finished [status: failed, host lost]. Read its output with job_output.",
    });
    expect(failed).toMatchObject({ status: "failed", detail: { label: "Failed" }, metadata: { status: "failed" }, error: "host lost" });
  });
  test("reads the status from the notice text when dsh's bounded summary truncated it", () => {
    const item = toolJobsNoticeItem({
      seq: 4,
      messageId: "m5",
      summary: `bash ${"x".repeat(130)}…`,
      text: "background job bash-cccc (bash: x) finished [status: failed, lost]. Read its output with job_output.",
    });
    expect(item).toMatchObject({ status: "failed", detail: { label: "Failed" }, error: "lost" });
  });
  test("keeps ids stable for replay and tolerates a compact notice", () => {
    const input = { seq: 9, messageId: "m6", summary: "bash echo hi", text: "" };
    expect(toolJobsNoticeItem(input)).toEqual(toolJobsNoticeItem({ ...input }));
    expect(toolJobsNoticeItem(input)).toMatchObject({
      callId: "tool-jobs:m6",
      id: "notice:9",
      status: "completed",
      error: null,
      detail: { label: "Completed", text: "bash echo hi" },
    });
  });
});

test("the subagent tool names Harness profiles only when there is a choice (ADR 65)", () => {
  const base = { id: "default", name: "default", description: "" };
  expect(profileParameter(undefined)).toEqual({} as never);
  expect(profileParameter([base])).toEqual({} as never);
  const { profile } = profileParameter([base, { id: "reviewer-b10a", name: "Reviewer", description: "Reads code" }]);
  expect(profile.enum).toEqual(["default", "Reviewer"]);
  expect(profile.description).toContain('"default"; "Reviewer" (Reads code). Yours when omitted.');
});

describe("permissions", () => {
  test("a tool is added when neither the harness nor one of Paseo's MCP servers brings it (ADR 66)", () => {
    const servers = new Set(["paseo", "docs"]);
    expect(["bash", "read", "subagent", "mcp__paseo__create_agent", "mcp__docs__search"].filter((name) => isAddedTool(name, servers))).toEqual([]);
    expect(["echo_text", "mcp__plugin__run"].filter((name) => isAddedTool(name, servers))).toEqual(["echo_text", "mcp__plugin__run"]);
  });
  test("approval cards describe the call, not the tool name again", () => {
    expect(permissionDescription("bash", { command: "ls", description: "List files" }, "Run bash")).toBe("List files");
    expect(permissionDescription("bash", { command: "ls" }, "Run bash")).toBeUndefined();
    expect(permissionDescription("pwsh", { command: "Get-ChildItem" }, "Run pwsh")).toBeUndefined();
    expect(permissionDescription("edit", { file_path: "a" }, "Run edit")).toBeUndefined();
    expect(permissionDescription("bash", { command: "rm -rf x" }, "Needs to write outside the workspace")).toBe("Needs to write outside the workspace");
    expect(permissionDescription("bash", { command: "rm x", description: "Delete x" }, "Auto review denied this call: not authorized")).toBe(
      "Auto review denied this call: not authorized\nDelete x",
    );
  });
  test("shell approvals are remembered per exact command, other tools per name", () => {
    expect(allowKey("bash", { command: "npm test" })).toBe("bash\u0000npm test");
    expect(allowKey("pwsh", { command: "Get-ChildItem" })).toBe("pwsh\u0000Get-ChildItem");
    expect(allowKey("write", { file_path: "a" })).toBe("write");
  });
  test("reads dsh's MCP tool names into a server and tool identity", () => {
    expect(mcpToolIdentity("mcp__paseo__list_agents")).toEqual({ server: "paseo", tool: "list_agents" });
    expect(mcpToolIdentity("mcp__my_server__read_file")).toEqual({ server: "my_server", tool: "read_file" });
    expect(mcpToolIdentity("mcp__my-server__a__b")).toEqual({ server: "my-server", tool: "a__b" });
    expect(mcpToolIdentity("bash")).toBeUndefined();
    expect(mcpToolIdentity("mcp__only_server")).toBeUndefined();
    expect(mcpToolIdentity("mcp__server__")).toBeUndefined();
    expect(mcpToolIdentity("mcp_server_tool")).toBeUndefined();
  });
  test("matches MCP preapproval by server and tool, leaving other tools alone", () => {
    const policy = { preapproved: [{ kind: "mcp" as const, server: "paseo", tool: "list_agents" }] };
    expect(isPreapprovedMcpTool("mcp__paseo__list_agents", policy)).toBe(true);
    expect(isPreapprovedMcpTool("mcp__paseo__create_agent", policy)).toBe(false);
    expect(isPreapprovedMcpTool("mcp__other__list_agents", policy)).toBe(false);
    expect(isPreapprovedMcpTool("bash", policy)).toBe(false);
    expect(isPreapprovedMcpTool("mcp__paseo__list_agents", undefined)).toBe(false);
    expect(isPreapprovedMcpTool("mcp__paseo__list_agents", { preapproved: [] })).toBe(false);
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
  test("keeps a provider-switch chat history before the user prompt once, in both the live echo and replay", async () => {
    const history = [
      "<chat-history-summary>",
      "[User] Fix the bug",
      "[Assistant] Done",
      "</chat-history-summary>",
    ].join("\n");
    const content: ProviderContent[] = [
      {
        type: "text",
        mimeType: "text/plain",
        contextKind: "chat_history",
        title: "Chat history",
        text: history,
      },
      { type: "text", text: "Continue here" },
    ];
    // Paseo records the live echo's text as providerPromptText and compares it with its own replay
    // of the dsh session, so both paths must produce the same text without repeating the history.
    expect(promptText(content)).toBe(`${history}\nContinue here`);
    const ctx = { attachments: { imageLimits: { mediaTypes: [] } } } as unknown as Parameters<typeof toDshContent>[0];
    const blocks = await toDshContent(ctx, content, { imagesSupported: false });
    expect(blocks).toEqual([
      { type: "text", text: history },
      { type: "text", text: "Continue here" },
    ]);
    expect(contentText(blocks as ReadonlyArray<{ type: string; text?: string }>)).toBe(promptText(content));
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
    // Command Code requires a session id: the body's prompt_cache_key over Chat Completions,
    // the x-session-affinity header over Anthropic Messages.
    expect(models[0]).toMatchObject({ compat: { sendSessionAffinityHeaders: true } });
    expect(models[1]).toMatchObject({ compat: { promptCacheKeyMode: "enabled" } });
    expect(models[2]).toMatchObject({ compat: { promptCacheKeyMode: "enabled" } });
    expect(thinkingLevelMap(["off", "low", "high"])).toEqual({ minimal: null, low: "low", medium: null, high: "high", xhigh: null, max: null });
    expect(routeModels(catalog, { zdr: true, zdrOnly: true }).map((model) => model.id)).toEqual(["claude-sonnet-5-5", "deepseek/deepseek-v4.1-flash"]);
    expect(routeModels(catalog, { zdr: false, zdrOnly: false }).every((model) => model.headers === undefined)).toBe(true);
  });

  test("decides plan access as Command Code's CLI does", async () => {
    const { activePlan, listedModels, planIncludes, planMonthlyCredits, planName } = await import("./commandcode-catalog.js");
    const goat = "individual-goat";
    // By minimum plan when both plans are ranked.
    expect(planIncludes(goat, { minimumPlan: "individual-go", category: "opensource" })).toBe(true);
    expect(planIncludes(goat, { minimumPlan: "individual-goat", category: "opensource" })).toBe(true);
    expect(planIncludes(goat, { minimumPlan: "individual-pro", category: "opensource" })).toBe(false);
    expect(planIncludes(goat, { minimumPlan: "individual-provider", category: "premium" })).toBe(false);
    expect(planIncludes("individual-max", { minimumPlan: "individual-provider", category: "premium" })).toBe(true);
    // A model no plan includes.
    expect(planIncludes("teams-pro", { minimumPlan: null, category: "premium" })).toBe(false);
    // By category when the minimum plan is absent or unknown.
    expect(planIncludes(goat, { category: "premium" })).toBe(false);
    expect(planIncludes(goat, { minimumPlan: "individual-new", category: "opensource" })).toBe(true);
    expect(planIncludes("individual-pro", { category: "premium" })).toBe(true);
    // Not filtered: no plan, an unknown plan, or a model without a known category.
    expect(planIncludes(null, { minimumPlan: "individual-max", category: "premium" })).toBe(true);
    expect(planIncludes("enterprise", { minimumPlan: "individual-max", category: "premium" })).toBe(true);
    expect(planIncludes(goat, { minimumPlan: "individual-max" })).toBe(true);

    expect(activePlan({ success: true, data: { planId: goat, status: "active" } })).toBe(goat);
    expect(activePlan({ data: { planId: goat, status: "past_due" } })).toBe(goat);
    expect(activePlan({ data: { planId: goat, status: "canceled" } })).toBeNull();
    expect(activePlan({ data: null })).toBeNull();
    expect([planName(goat), planName("individual-pro-v1"), planName("teams-pro"), planName("individual-starter"), planName("teams-scale")]).toEqual(["GOAT", "Pro", "Teams Pro", "Starter", "Teams Scale"]);
    expect(
      ["individual-go", "individual-go-v1", "individual-goat", "individual-pro", "individual-pro-v1", "individual-provider", "individual-max", "individual-ultra", "teams-pro"].map((id) => planMonthlyCredits(id)),
    ).toEqual([10, 10, 70, 30, 80, 15, 150, 300, 40]);
    expect(planMonthlyCredits("INDIVIDUAL_GOAT")).toBe(70);
    expect(planMonthlyCredits("individual-goat-extra")).toBe(70);
    expect(planMonthlyCredits("individual-unknown")).toBeUndefined();

    const models = [
      { id: "a", minimumPlan: "individual-go", category: "opensource" },
      { id: "b", minimumPlan: "individual-pro", category: "premium" },
      { id: "c", minimumPlan: "individual-goat", category: "opensource" },
    ];
    expect(listedModels(models, goat, []).map((model) => model.id)).toEqual(["a", "c"]);
    // The chosen models in the chosen order, without ones the plan leaves out.
    expect(listedModels(models, goat, ["c", "b", "a", "c", "gone"]).map((model) => model.id)).toEqual(["c", "a"]);
    expect(listedModels(models, undefined, ["b"]).map((model) => model.id)).toEqual(["b"]);
  });

  test("reads each model's minimum plan and category", async () => {
    const { parseCatalog } = await import("./commandcode.js");
    const catalog = parseCatalog(
      { data: [{ id: "x", context_length: 10, minimumPlan: "individual-pro", category: "premium" }, { id: "y", context_length: 10, minimumPlan: null }, { id: "z", context_length: 10 }] },
      undefined,
      1,
    );
    expect(catalog.models.map((model) => [model.id, model.minimumPlan, model.category])).toEqual([
      ["x", "individual-pro", "premium"],
      ["y", null, undefined],
      ["z", undefined, undefined],
    ]);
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
    expect(commandCodeUsage({ credits: {} }, { data: { planId: "individual-goat", status: "canceled" } }).planLabel).toBeUndefined();
    expect(usage.balances).toEqual([{ id: "credits", label: "Credits", remaining: 18, unit: "usd" }]);
    expect(usage.windows).toEqual([
      { id: "rolling", label: "5-hour limit", shortLabel: "5h", durationSeconds: 18000, usedPct: 25, limited: false, resetsAt: new Date(1795999999000).toISOString() },
      { id: "monthly", label: "Monthly limit", shortLabel: "mo", usedPct: ((70 + 5 + 0.5 - 18) / (70 + 5 + 0.5)) * 100, limited: false },
    ]);
  });

  test("computes Command Code's monthly usage as its CLI does", async () => {
    const { commandCodeUsage } = await import("./quota.js");
    const subscription = { data: { planId: "individual-goat", status: "active", currentPeriodEnd: "2027-01-01T00:00:00.000Z" } };
    const usage = commandCodeUsage({ credits: { monthlyCredits: 68.21, purchasedCredits: 0, freeCredits: 0 } }, subscription);
    expect(usage.windows).toEqual([
      {
        id: "monthly",
        label: "Monthly limit",
        shortLabel: "mo",
        usedPct: ((70 - 68.21) / 70) * 100,
        limited: false,
        resetsAt: "2027-01-01T00:00:00.000Z",
      },
    ]);
    expect(usage.balances).toEqual([{ id: "credits", label: "Credits", remaining: 68.21, unit: "usd" }]);
    // Purchased and free credits join both the pool and the remainder, as the CLI does.
    expect(commandCodeUsage({ credits: { monthlyCredits: 60, purchasedCredits: 8, freeCredits: 2 } }, subscription).windows[0]?.usedPct).toBe(
      ((70 + 8 + 2 - (60 + 8 + 2)) / (70 + 8 + 2)) * 100,
    );
    // A remainder above the plan allowance never yields a negative percentage.
    expect(commandCodeUsage({ credits: { monthlyCredits: 80 } }, subscription).windows[0]).toMatchObject({ usedPct: 0, limited: false });
    expect(commandCodeUsage({ credits: { monthlyCredits: 0, purchasedCredits: 0, freeCredits: 0 } }, subscription).windows[0]).toMatchObject({ usedPct: 100, limited: true });
    // No monthly window without a known allowance or credit reading.
    expect(commandCodeUsage({ credits: { monthlyCredits: 10 } }, { data: { planId: "individual-goat", status: "canceled" } }).windows).toEqual([]);
    expect(commandCodeUsage({ credits: { monthlyCredits: 10 } }, { data: { planId: "individual-unknown", status: "active" } }).windows).toEqual([]);
    expect(commandCodeUsage({ credits: {} }, subscription).windows).toEqual([]);
  });
});

describe("system prompt templates", () => {
  test("accepts dsh's variables and refuses what dsh would refuse", async () => {
    const { templateProblem } = await import("./system-prompt-settings.js");
    expect(templateProblem("persona prefix", "You run {{model}} from {{provider}} inside Paseo.")).toBeUndefined();
    expect(templateProblem("persona prefix", "Plain text, and a lone {{ brace.")).toBeUndefined();
    expect(templateProblem("persona prefix", "Hello {{user}}")).toMatch(/unknown prompt variable "\{\{user\}\}".*model, provider/);
    expect(templateProblem("persona suffix", "Bad {{ model }} reference")).toMatch(/malformed prompt variable reference/);
  });
});

describe("provider proxies", () => {
  test("takes the route header out of every header shape undici passes", async () => {
    const { takeRoute, ROUTE_HEADER } = await import("./provider-proxy.js");
    expect(takeRoute([["accept", "a"], [ROUTE_HEADER, "commandcode"]])).toEqual({ route: "commandcode", headers: [["accept", "a"]] });
    expect(takeRoute(["accept", "a", "X-Paseo-Harness-Proxy-Route", "opencode-go"])).toEqual({ route: "opencode-go", headers: ["accept", "a"] });
    expect(takeRoute({ accept: "a", [ROUTE_HEADER]: "x" })).toEqual({ route: "x", headers: { accept: "a" } });
    const headers = new Headers({ accept: "a", [ROUTE_HEADER]: "y" });
    expect(takeRoute(headers)).toEqual({ route: "y", headers: [["accept", "a"]] });
    expect(takeRoute([["accept", "a"]]).route).toBeUndefined();
    expect(takeRoute(undefined)).toEqual({ route: undefined, headers: undefined });
  });

  test("accepts only HTTP and HTTPS proxies, and hides their passwords", async () => {
    const { maskProxyUrl, parseProxies, proxyUrlProblem } = await import("./provider-proxy.js");
    expect(proxyUrlProblem("http://proxy.example:8080")).toBeUndefined();
    expect(proxyUrlProblem("https://user:pass@proxy.example")).toBeUndefined();
    expect(proxyUrlProblem("socks5://proxy.example:1080")).toMatch(/SOCKS/);
    expect(proxyUrlProblem("proxy.example:8080")).toBeDefined();
    expect(maskProxyUrl("http://user:secret@proxy.example:8080")).toBe("http://user:•••@proxy.example:8080");
    expect(maskProxyUrl("http://proxy.example:8080/")).toBe("http://proxy.example:8080");
    expect(parseProxies('{"commandcode":"http://p:1","bad":1}')).toEqual({ commandcode: "http://p:1" });
    expect(parseProxies("not json")).toEqual({});
  });
});

describe("Experiential Labs", () => {
  const publicCatalog = {
    models: [
      {
        model: { slug: "claude-opus-5.5", display_name: "Claude Opus 5.5", context_window: 1000000, max_output_tokens: 128000, input_modalities: ["text", "image", "pdf"], output_modalities: ["text"] },
        providers: [
          { id: "p1", provider: "anthropic", status: "active", routable: true, input_nano_usd_per_million: 3000000000, output_nano_usd_per_million: 15000000000, cached_input_nano_usd_per_million: 150000000, cache_write_input_nano_usd_per_million: 3750000000, capabilities: { supported_reasoning_efforts: ["low", "medium", "high", "xhigh", "max"] } },
        ],
        default_provider_ids: ["p1"],
      },
      {
        model: { slug: "gpt-6-luna", display_name: "GPT-6 Luna", context_window: 1050000, max_output_tokens: 128000, input_modalities: ["text"], output_modalities: ["text"] },
        providers: [
          { id: "fallback", provider: "other", status: "active", input_nano_usd_per_million: 9000000000, output_nano_usd_per_million: 99000000000, capabilities: { supported_reasoning_efforts: ["none", "low", "high"] } },
          { id: "p2", provider: "openai", status: "active", routable: true, input_nano_usd_per_million: 500000000, output_nano_usd_per_million: 2000000000, cached_input_nano_usd_per_million: 50000000, cache_write_input_nano_usd_per_million: 625000000, capabilities: { supported_reasoning_efforts: ["none", "low", "high"] } },
        ],
        default_provider_ids: ["p2"],
      },
      { model: { slug: "whisper-x", input_modalities: ["audio"], output_modalities: ["text"] }, providers: [] },
      { model: { slug: "image-gen", input_modalities: ["text"], output_modalities: ["image"] }, providers: [] },
    ],
  };
  const keyList = {
    object: "list",
    data: [
      { id: "claude-opus-5.5", context_window_tokens: 1000000, maximum_output_tokens: 128000, supports_reasoning: true, supported_reasoning_efforts: ["low", "medium", "high", "max"], input_cost_per_million_tokens_usd: 4, output_cost_per_million_tokens_usd: 20, data_policy: { zdr: true } },
      { id: "gpt-6-luna", context_window_tokens: 1050000, maximum_output_tokens: 128000, pricing: { input_nano_usd_per_million_tokens: 1250000000, output_nano_usd_per_million_tokens: 10000000000 } },
      { id: "gpt-6-luna:free", context_window_tokens: 1050000, maximum_output_tokens: 128000 },
      { id: "whisper-x", context_window_tokens: 1000 },
      { id: "image-gen", context_window_tokens: 1000 },
      { id: "claude-fable-5-batch", context_window_tokens: 200000 },
      { id: "jev-latest", context_window_tokens: 1000 },
      { id: "no-context" },
    ],
  };

  test("lists the chat models the key may call, named and typed from the public catalog", async () => {
    const { parseKeyCatalog, parsePublicCatalog } = await import("./explabs.js");
    const catalog = parseKeyCatalog(keyList, parsePublicCatalog(publicCatalog), "xpl_key", 1);
    expect(catalog.models.map((model) => [model.id, model.name, model.input, model.zdr])).toEqual([
      ["claude-opus-5.5", "Claude Opus 5.5", ["text", "image"], true],
      ["gpt-6-luna", "GPT-6 Luna", ["text"], false],
      ["gpt-6-luna:free", "GPT-6 Luna (free)", ["text"], false],
    ]);
    // A model without its own levels takes the public catalog's.
    expect(catalog.models[1]).toMatchObject({ efforts: ["none", "low", "high"], reasoning: true, pricing: { input: 1.25, output: 10 } });
    expect(catalog.models[0]).toMatchObject({ contextWindow: 1000000, maxOutputTokens: 128000, pricing: { input: 4, output: 20 } });
    expect(catalog.key).not.toContain("xpl_key");
  });

  test("lists the public catalog's models when the key's list carries only IDs", async () => {
    const { parseKeyCatalog, parsePublicCatalog } = await import("./explabs.js");
    const listed = {
      object: "list",
      data: [
        { id: "claude-opus-5.5", object: "model", created: 0, owned_by: "exp" },
        { id: "gpt-6-luna", object: "model", created: 0, owned_by: "exp" },
        { id: "gpt-6-luna:free", object: "model", created: 0, owned_by: "exp" },
        { id: "whisper-x", object: "model", created: 0, owned_by: "exp" },
        { id: "not-in-the-public-catalog", object: "model", created: 0, owned_by: "exp" },
      ],
    };
    const catalog = parseKeyCatalog(listed, parsePublicCatalog(publicCatalog), "xpl_key", 1);
    expect(catalog.models.map((model) => model.id)).toEqual(["claude-opus-5.5", "gpt-6-luna", "gpt-6-luna:free"]);
    expect(catalog.models[0]).toMatchObject({ name: "Claude Opus 5.5", contextWindow: 1000000, maxOutputTokens: 128000, input: ["text", "image"], efforts: ["low", "medium", "high", "xhigh", "max"], reasoning: true, zdr: false, pricing: { input: 3, output: 15, cacheRead: 0.15, cacheWrite: 3.75 } });
    expect(catalog.models[1]).toMatchObject({ name: "GPT-6 Luna", contextWindow: 1050000, maxOutputTokens: 128000, input: ["text"], efforts: ["none", "low", "high"], reasoning: true, pricing: { input: 0.5, output: 2, cacheRead: 0.05, cacheWrite: 0.625 } });
    expect(catalog.models[2]).toMatchObject({ name: "GPT-6 Luna (free)", contextWindow: 1050000, pricing: { input: 0.5 } });
  });

  test("speaks Anthropic Messages to Claude and Chat Completions to the rest, with each model's levels", async () => {
    const { explabsPiModel, explabsThinkingLevelMap, parseKeyCatalog, parsePublicCatalog } = await import("./explabs.js");
    const [claude, gpt] = parseKeyCatalog(keyList, parsePublicCatalog(publicCatalog), "k", 1).models.map(explabsPiModel);
    expect([claude?.api, claude?.baseUrl, gpt?.api, gpt?.baseUrl]).toEqual(["anthropic-messages", "https://api.experientiallabs.ai", "openai-completions", "https://api.experientiallabs.ai/v1"]);
    expect(explabsThinkingLevelMap(["none", "low", "high"])).toEqual({ off: "none", minimal: null, low: "low", medium: null, high: "high", xhigh: null, max: null });
    expect(gpt?.thinkingLevelMap).toMatchObject({ off: "none", low: "low", high: "high" });
  });

  test("reads the plan, credits, allowances, and each included model's token windows", async () => {
    const { explabsUsage } = await import("./quota.js");
    const usage = explabsUsage({
      data: {
        total_credits: 120,
        total_usage: 37.5,
        plan: {
          tier: "pro",
          allowance: {
            today: { used_credits: 350, limit_credits: 700, remaining_credits: 350, resets_at: "2026-12-03T00:00:00Z" },
            billing_cycle: { used_credits: 2100, limit_credits: 21000, remaining_credits: 18900, resets_at: "2026-12-31T00:00:00Z" },
          },
          included_models: [{ slug: "claude-opus-5.5", name: "Claude Opus 5.5", windows: [{ window: "5h", used_tokens: 1000, limit_tokens: 1000, remaining_tokens: 0, resets_at: "2026-12-02T15:00:00Z" }] }],
        },
      },
    });
    expect(usage.planLabel).toBe("Pro");
    expect(usage.balances).toEqual([{ id: "credits", label: "Credits", remaining: 82.5, unit: "usd" }]);
    expect(usage.windows.map((window) => [window.id, window.shortLabel, Math.round(window.usedPct), window.limited, window.summary])).toEqual([
      ["today", "day", 50, false, undefined],
      ["cycle", "cycle", 10, false, undefined],
      ["model:claude-opus-5.5:5h", "5h", 100, true, false],
    ]);
    expect(usage.windows[2]?.label).toBe("Claude Opus 5.5: 5-hour tokens");
    // The billing cycle is reference only: an exhausted counter still never marks the account limited.
    const cycle = explabsUsage({
      data: {
        plan: {
          tier: "pro",
          allowance: {
            today: { used_credits: 0, limit_credits: 700, remaining_credits: 700, resets_at: "2026-12-27T00:00:00Z" },
            billing_cycle: { used_credits: 2018.99, limit_credits: 2000, remaining_credits: 0, resets_at: "2027-01-19T00:00:00Z" },
          },
        },
      },
    });
    expect(cycle.windows.find((window) => window.id === "cycle")).toMatchObject({
      label: "Billing cycle allowance (reference)",
      usedPct: 100,
      limited: false,
      resetsAt: "2027-01-19T00:00:00.000Z",
    });
    // The Free plan has no allowance and a null plan reads as credits only.
    expect(explabsUsage({ data: { total_credits: 5, total_usage: 1, plan: null } })).toEqual({ windows: [], balances: [{ id: "credits", label: "Credits", remaining: 4, unit: "usd" }] });
  });
});

describe("Sakura AI Engine", () => {
  const list = {
    object: "list",
    data: [
      { id: "whisper-large-v3-turbo", object: "model", owned_by: "sakura" },
      { id: "preview/Qwen3-VL-30B-A3B-Instruct", object: "model", owned_by: "sakura" },
      { id: "preview/GLM-5.3-Flash", object: "model", owned_by: "sakura" },
      { id: "gpt-oss-120b", object: "model", owned_by: "sakura" },
      { id: "llm-jp-3.1-8x13b-instruct4", object: "model", owned_by: "sakura" },
      { id: "preview/Qwen3-0.6B-cpu", object: "model", owned_by: "sakura" },
      { id: "preview/Phi-4-mini-instruct-cpu", object: "model", owned_by: "sakura" },
      { id: "preview/Qwen3-Embedding-4B-FP16", object: "model", owned_by: "sakura" },
      { id: "preview/gemma-4-31B-it", object: "model", owned_by: "sakura" },
      { id: "preview/Qwen3.6-35B-A3B", object: "model", owned_by: "sakura" },
      { id: "preview/DeepSeek-V4.1-Flash-1017", object: "model", owned_by: "sakura" },
      { id: "preview/Kimi-K2.7-Code", object: "model", owned_by: "sakura" },
      { id: "multilingual-e5-large", object: "model", owned_by: "sakura" },
    ],
  };

  test("lists the documented free-plan models that support tool calls, in the manual's order", async () => {
    const { KNOWN_MODELS, availableModels, parseSakuraCatalog } = await import("./sakura-ai-engine.js");
    expect(KNOWN_MODELS.map((model) => [model.id, model.name])).toEqual([
      ["gpt-oss-120b", "GPT-OSS 120B"],
      ["preview/gemma-4-31B-it", "Gemma 4 31B IT"],
      ["preview/Qwen3.6-35B-A3B", "Qwen3.6 35B-A3B"],
      ["preview/Kimi-K2.7-Code", "Kimi K2.7 Code"],
      ["preview/GLM-5.3-Flash", "GLM-5.3 Flash"],
      ["preview/DeepSeek-V4.1-Flash-1017", "DeepSeek V4.1 Flash 1017"],
    ]);
    const catalog = parseSakuraCatalog(list, "UUID:secret", 1);
    expect(catalog.key).not.toContain("UUID");
    expect(catalog.ids).toEqual(KNOWN_MODELS.map((model) => model.id));
    expect(availableModels(catalog).map((model) => model.id)).toEqual(KNOWN_MODELS.map((model) => model.id));
    expect(availableModels({ format: 1, key: "k", fetchedAt: 1, ids: ["preview/GLM-5.3-Flash"] }).map((model) => model.id)).toEqual(["preview/GLM-5.3-Flash"]);
    // Without a key or a readable list, the documented free-plan models still serve.
    expect(availableModels(undefined)).toBe(KNOWN_MODELS);
    expect(() => parseSakuraCatalog({ object: "list" }, "k")).toThrow(/no data array/);
  });

  test("builds Chat Completions models with max_tokens, the manual's limits, and each reasoning control", async () => {
    const { KNOWN_MODELS, parseSakuraCatalog, sakuraPiModel, sakuraThinkingLevelMap } = await import("./sakura-ai-engine.js");
    const piModels = parseSakuraCatalog(list, "k", 1).ids.map((id) => sakuraPiModel(KNOWN_MODELS.find((model) => model.id === id)!));
    expect(piModels.every((model) => model.api === "openai-completions" && model.baseUrl === "https://api.ai.sakura.ad.jp/v1")).toBe(true);
    expect(piModels.map((model) => [model.id, model.input.join(","), model.contextWindow, model.maxTokens])).toEqual([
      ["gpt-oss-120b", "text", 131_072, 32_000],
      ["preview/gemma-4-31B-it", "text,image", 262_144, 32_000],
      ["preview/Qwen3.6-35B-A3B", "text,image", 262_144, 32_000],
      ["preview/Kimi-K2.7-Code", "text,image", 262_144, 32_000],
      ["preview/GLM-5.3-Flash", "text,image", 1_048_575, 32_000],
      ["preview/DeepSeek-V4.1-Flash-1017", "text,image", 1_048_575, 32_000],
    ]);
    const byId = new Map(piModels.map((model) => [model.id, model]));
    expect(byId.get("gpt-oss-120b")?.thinkingLevelMap).toEqual({ off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: null, max: null });
    expect(byId.get("preview/Qwen3.6-35B-A3B")?.thinkingLevelMap).toEqual({ off: "none", minimal: null, low: "low", medium: "medium", high: "high", xhigh: null, max: null });
    expect(byId.get("preview/DeepSeek-V4.1-Flash-1017")?.thinkingLevelMap).toEqual({ off: "none", minimal: null, low: "low", medium: "medium", high: "high", xhigh: null, max: null });
    expect(byId.get("preview/gemma-4-31B-it")?.thinkingLevelMap).toEqual({ off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: null, max: null });
    expect(byId.get("preview/GLM-5.3-Flash")?.thinkingLevelMap).toEqual({ off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: null, max: null });
    // Kimi K2.7 Code takes no reasoning_effort at all, so no level is sent and none is offered.
    expect(byId.get("preview/Kimi-K2.7-Code")?.thinkingLevelMap).toEqual({ off: null, minimal: null, low: null, medium: null, high: null, xhigh: null, max: null });
    expect(byId.get("preview/Kimi-K2.7-Code")?.compat).toMatchObject({ supportsStore: false, supportsDeveloperRole: false, supportsReasoningEffort: false, maxTokensField: "max_tokens" });
    expect(byId.get("gpt-oss-120b")?.compat).toMatchObject({ supportsReasoningEffort: true, maxTokensField: "max_tokens" });
    expect(sakuraThinkingLevelMap(KNOWN_MODELS[2]!)).toEqual({ off: "none", minimal: null, low: "low", medium: "medium", high: "high", xhigh: null, max: null });
    expect(piModels.every((model) => model.reasoning)).toBe(true);
    expect(piModels.every((model) => model.cost.input === 0 && model.cost.output === 0)).toBe(true);
  });
});

describe("Mistral Vibe", () => {
  const catalog = {
    models: [
      {
        id: "mistral-large-4-0",
        label: "Mistral Large 4",
        max_context_length: 1_048_576,
        parameters: { reasoning: ["low", "medium", "high"] },
        capabilities: { completion_chat: true, function_calling: true, vision: true },
      },
      {
        id: "zai-glm-5-3",
        label: "GLM 5.3 (Mistral Hosted)",
        max_context_length: 1_048_576,
        parameters: { reasoning: ["low", "high", "max"] },
        capabilities: { completion_chat: true, function_calling: true, vision: false },
      },
      {
        id: "no-tools",
        label: "No tools",
        max_context_length: 1000,
        parameters: { reasoning: [] },
        capabilities: { completion_chat: true, function_calling: false, vision: true },
      },
    ],
  };

  test("lists the Vibe Code catalog's chat models with tools, labels, limits, vision, and reasoning", async () => {
    const { KNOWN_MODELS, availableModels, parseMistralVibeCatalog } = await import("./mistral-vibe.js");
    expect(KNOWN_MODELS.map((model) => model.id)).toEqual([
      "mistral-large-4-0",
      "mistral-5-0-flash",
      "mistral-5-0-nano",
      "mistral-medium-latest",
      "zai-glm-5-3",
      "zai-glm-5-3-flash",
      "zai-glm-5-3-flash-vibe-free",
      "deepseek-v4-1-flash-1017",
    ]);
    const parsed = parseMistralVibeCatalog(catalog, "vibe-key", 1);
    expect(parsed.key).not.toContain("vibe-key");
    expect(parsed.models).toEqual([
      { id: "mistral-large-4-0", name: "Mistral Large 4", contextWindow: 1_048_576, input: ["text", "image"], efforts: ["low", "medium", "high"], reasoning: true },
      { id: "zai-glm-5-3", name: "GLM 5.3 (Mistral Hosted)", contextWindow: 1_048_576, input: ["text"], efforts: ["low", "high", "max"], reasoning: true },
    ]);
    expect(availableModels(parsed)).toBe(parsed.models);
    // Without a key or a readable catalog, the Vibe Code snapshot still serves.
    expect(availableModels(undefined)).toBe(KNOWN_MODELS);
    expect(() => parseMistralVibeCatalog({}, "k")).toThrow(/no models array/);
  });

  test("builds Mistral Chat Completions models with the Vibe metadata header and each model's levels", async () => {
    const { mistralVibePiModel, mistralVibeThinkingLevelMap, parseMistralVibeCatalog } = await import("./mistral-vibe.js");
    const [large, glm] = parseMistralVibeCatalog(catalog, "k", 1).models.map(mistralVibePiModel);
    expect(large).toMatchObject({
      api: "mistral-conversations",
      baseUrl: "https://api.mistral.ai",
      contextWindow: 1_048_576,
      maxTokens: 128_000,
      input: ["text", "image"],
      reasoning: true,
      compat: { supportsStrictMode: false },
    });
    expect(large?.headers).toEqual({ "x-metadata": JSON.stringify({ call_source: "vibe_code", call_type: "main_call" }) });
    expect(large?.thinkingLevelMap).toEqual({ off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: null, max: null });
    expect(glm?.thinkingLevelMap).toEqual({ off: null, minimal: null, low: "low", medium: null, high: "high", xhigh: null, max: "max" });
    expect(glm?.input).toEqual(["text"]);
    const plain = mistralVibePiModel({ id: "plain", name: "Plain", contextWindow: 4096, input: ["text"], efforts: [], reasoning: false });
    expect(plain).toMatchObject({ reasoning: false, compat: { supportsStrictMode: false } });
    expect(plain).not.toHaveProperty("thinkingLevelMap");
    expect(mistralVibeThinkingLevelMap({ id: "x", name: "X", contextWindow: 1, input: ["text"], efforts: ["none", "high"], reasoning: true })).toEqual({
      off: "none",
      minimal: null,
      low: null,
      medium: null,
      high: "high",
      xhigh: null,
      max: null,
    });
  });

  test("streams Vibe's structured content blocks through the route's Mistral protocol", async () => {
    const { createServer } = await import("node:http");
    const { createModels } = await import("@earendil-works/pi-ai/models");
    const { mistralVibePiModel } = await import("./mistral-vibe.js");
    const { piProvider } = await import("./pi-route.js");
    let seen: { url?: string; headers: Record<string, unknown>; body: Record<string, unknown> } | undefined;
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        seen = { url: request.url, headers: request.headers, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown> };
        response.writeHead(200, { "content-type": "text/event-stream" });
        const chunk = (delta: Record<string, unknown>, finishReason: string | null = null, extra: Record<string, unknown> = {}) =>
          `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "mistral-5-0-nano", choices: [{ index: 0, delta, finish_reason: finishReason }], ...extra })}\n\n`;
        response.write(chunk({ role: "assistant", content: "" }));
        response.write(chunk({ content: [{ type: "thinking", thinking: [{ type: "text", text: "Plan" }] }] }));
        response.write(chunk({ content: [{ type: "text", text: "Hello" }] }));
        response.write(chunk({ content: " world" }));
        response.write(chunk({}, "stop", { usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } }));
        response.end("data: [DONE]\n\n");
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      const base = `http://127.0.0.1:${port}`;
      const model = {
        ...mistralVibePiModel({ id: "mistral-5-0-nano", name: "Mistral 5 Nano", contextWindow: 8192, input: ["text"], efforts: ["low", "high"], reasoning: true }),
        baseUrl: base,
      };
      const provider = piProvider("mistral-vibe", "Mistral Vibe", base, [model]);
      const models = createModels();
      models.setProvider(provider);
      const events: Array<{ type: string; delta?: string; error?: { errorMessage?: string } }> = [];
      for await (const event of models.streamSimple(model, { messages: [{ role: "user", content: "hi", timestamp: 1 }] }, { apiKey: "test-key", reasoning: "low", maxTokens: 100 })) {
        events.push(event as { type: string; delta?: string; error?: { errorMessage?: string } });
      }
      expect(events.some((event) => event.type === "done")).toBe(true);
      expect(events.filter((event) => event.type === "thinking_delta").map((event) => event.delta).join("")).toBe("Plan");
      expect(events.filter((event) => event.type === "text_delta").map((event) => event.delta).join("")).toBe("Hello world");
      expect(seen?.url).toBe("/v1/chat/completions");
      expect(seen?.headers["x-metadata"]).toBe(JSON.stringify({ call_source: "vibe_code", call_type: "main_call" }));
      expect(seen?.body).toMatchObject({ max_tokens: 100, reasoning_effort: "low" });
      expect(seen?.body).not.toHaveProperty("store");
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    }
  });

  test("reads the API and Vibe monthly budgets separately, with plan labels and reset times", async () => {
    const { mistralUsage, quotaSupported } = await import("./quota.js");
    const budget = {
      vibe_budget: {
        usage_percentage: 2.0057,
        initial_budget: 150,
        currency: "USD",
        reset_at: "2027-01-05T00:00:00Z",
        payg_enabled: false,
        windows: [{ name: "month", counts_for: "customer", amount: 150, used: 3.00855, usage_percentage: 2.0057, resets_at: "2027-01-05T00:00:00Z" }],
      },
      api_budget: {
        usage_percentage: 46.4633,
        initial_budget: 15,
        currency: "USD",
        reset_at: "2026-12-05T00:00:00Z",
        payg_enabled: false,
        windows: [{ name: "month", counts_for: "customer", amount: 15, used: 6.9695, usage_percentage: 46.4633, resets_at: "2026-12-05T00:00:00Z" }],
      },
    };
    const subscription = { plan_name: "EDU", payg_enabled: false, vibe_payg_enabled: false, enterprise: false };
    expect(mistralUsage(budget, subscription, "vibe")).toEqual({
      planLabel: "Student",
      windows: [
        { id: "month", label: "Vibe monthly budget", shortLabel: "mo", usedPct: 2.0057, limited: false, resetsAt: "2027-01-05T00:00:00.000Z" },
      ],
    });
    expect(mistralUsage(budget, subscription, "api")).toEqual({
      planLabel: "Student",
      windows: [
        { id: "month", label: "API monthly budget", shortLabel: "mo", usedPct: 46.4633, limited: false, resetsAt: "2026-12-05T00:00:00.000Z" },
      ],
    });
    expect(quotaSupported("mistral")).toBe(true);
    expect(quotaSupported("mistral-vibe")).toBe(true);
    // A reached budget stops requests unless pay-as-you-go bills past it.
    const spent = { api_budget: { usage_percentage: 100, initial_budget: 15, payg_enabled: false } };
    expect(mistralUsage(spent, subscription, "api").windows[0]).toMatchObject({ usedPct: 100, limited: true });
    expect(mistralUsage({ api_budget: { ...spent.api_budget, payg_enabled: true } }, subscription, "api").windows[0]).toMatchObject({ limited: false });
    expect(mistralUsage({ api_budget: { usage_percentage: 100, initial_budget: 15 } }, { ...subscription, payg_enabled: true }, "api").windows[0]).toMatchObject({ limited: false });
    // An older budget answer without windows still yields the month; a missing budget yields none.
    expect(mistralUsage({ api_budget: { usage_percentage: 12.5, initial_budget: 10, reset_at: 1795999999 } }, undefined, "api").windows).toEqual([
      { id: "month", label: "API monthly budget", shortLabel: "mo", usedPct: 12.5, limited: false, resetsAt: new Date(1795999999000).toISOString() },
    ]);
    expect(mistralUsage({ api_budget: { initial_budget: 10 } }, subscription, "vibe")).toEqual({ planLabel: "Student", windows: [] });
    expect(mistralUsage({ api_budget: { usage_percentage: 10, initial_budget: 10 } }, { plan_name: "TEAM", enterprise: true }, "api").planLabel).toBe("Enterprise");
  });
});

describe("bundled pi-ai routes", () => {
  test("serves a bundled pi-ai route's models and stream through the adapter", async () => {
    const { createServer } = await import("node:http");
    const { registerPiRoute } = await import("./pi-route.js");
    let seenBody: Record<string, unknown> | undefined;
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        seenBody = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
        response.writeHead(200, { "content-type": "text/event-stream" });
        const chunk = (delta: Record<string, unknown>, finishReason: string | null = null, extra: Record<string, unknown> = {}) =>
          `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "mock-model", choices: [{ index: 0, delta, finish_reason: finishReason }], ...extra })}\n\n`;
        response.write(chunk({ role: "assistant", content: "" }));
        response.write(chunk({ content: "Hello" }));
        response.write(chunk({}, "stop", { usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } }));
        response.end("data: [DONE]\n\n");
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      const base = `http://127.0.0.1:${port}`;
      const route = "bundled-test";
      const model = {
        id: "mock-model",
        name: "Mock Model",
        provider: route,
        api: "openai-completions",
        baseUrl: base,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 8192,
        maxTokens: 1024,
        reasoning: false,
      };
      const credentials = { resolve: () => Promise.resolve({ value: "test-key" }) };
      let adapter:
        | {
            listModels(provider: string): Promise<readonly { id: string; provider: string; name: string; inputModalities: string[] }[]>;
            imageRequestTarget(provider: string, model: string, image: unknown): { width: number; height: number };
            resolveModel(provider: string, model: string): Promise<{ context?: { contextWindow?: number }; defaultMaxTokens?: number }>;
            stream(options: unknown): AsyncIterable<{ type: string; text?: string }>;
          }
        | undefined;
      const ctx = {
        fiber: { entry: { options: { id: "llm-bundled-test" } } },
        llm: {
          registerAdapter: (_routes: readonly string[], registered: typeof adapter) => {
            adapter = registered;
            return Object.assign(() => {}, { replace: () => {} });
          },
          registerConfigurableProviders: () => {},
        },
        get: (name: string) => (name === "credentials" ? credentials : undefined),
        on: () => {},
        logger: { error: () => {} },
      };
      expect(
        registerPiRoute(ctx as never, {
          plugin: "llm-bundled-test",
          route,
          displayName: "Bundled Test",
          defaultBaseURL: base,
          keyRefs: ["BUNDLED_TEST_API_KEY"],
          apiKeyEnv: () => "BUNDLED_TEST_API_KEY",
          retryPolicy: () => undefined,
          models: () => ({ key: "mock", models: [model] as never }),
          listed: () => ["mock-model"],
          ready: Promise.resolve(),
        }),
      ).toBe(true);
      expect(await adapter!.listModels(route)).toEqual([{ provider: route, id: "mock-model", name: "Mock Model", inputModalities: ["text"] }]);
      // dsh learns the model's output cap so its output fitting and compaction recovery apply.
      expect(await adapter!.resolveModel(route, "mock-model")).toMatchObject({
        context: { contextWindow: 8192 },
        defaultMaxTokens: 1024,
      });
      // A tall screenshot is scaled to dsh 0.4's 2000 px default instead of being rejected.
      const tall = adapter!.imageRequestTarget(route, "mock-model", { width: 1000, height: 6000 });
      expect(tall.height).toBeLessThanOrEqual(2000);
      expect(tall.width).toBeLessThan(1000);
      const chunks: Array<{ type: string; text?: string }> = [];
      for await (const chunk of adapter!.stream({
        provider: route,
        model: "mock-model",
        messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
        maxTokens: 100,
      }))
        chunks.push(chunk);
      expect(chunks.filter((chunk) => chunk.type === "text-delta").map((chunk) => chunk.text).join("")).toBe("Hello");
      expect(chunks.some((chunk) => chunk.type === "finish")).toBe(true);
      expect(seenBody).toMatchObject({ model: "mock-model", max_completion_tokens: 100 });
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    }
  });
});

describe("Fireworks Nexus", () => {
  const plans = (tier: string, state: string, allowModelChoice: boolean) => ({
    nexusPlans: [{ tier, state, allowModelChoice, currentPeriodStartTime: "2026-12-20T00:00:00Z", currentPeriodEndTime: "2026-12-28T00:00:00Z" }],
  });
  const catalog = {
    data: [
      {
        id: "accounts/fireworks/models/deepseek-v4p1-flash",
        object: "model",
        serverless_mode: "standard",
        inference_geo: "global",
        use_cases: ["coding"],
        display_name: "DeepSeek V4.1 Flash",
        context_length: 1_048_576,
        input_modalities: ["text", "image"],
        pricing: [
          { sku: "LLM input tokens (cached)", amount: "0.006", unit: "1M tokens" },
          { sku: "LLM input tokens (uncached)", amount: "0.3", unit: "1M tokens" },
          { sku: "LLM output tokens", amount: "1.2", unit: "1M tokens" },
        ],
        created: 1789019014,
      },
      {
        id: "accounts/fireworks/models/deepseek-v4p1-flash-1017",
        object: "model",
        serverless_mode: "standard",
        inference_geo: "global",
        use_cases: ["coding"],
        display_name: "DeepSeek V4.1 Flash 1017",
        context_length: 1_048_576,
        input_modalities: ["text", "image"],
        aliases: ["accounts/fireworks/routers/deepseek-flash-latest"],
        pricing: [{ sku: "LLM input tokens (uncached)", amount: "0.3", unit: "1M tokens" }, { sku: "LLM output tokens", amount: "1.2", unit: "1M tokens" }],
        created: 1790000000,
      },
      {
        id: "accounts/fireworks/models/glm-5p3",
        object: "model",
        serverless_mode: "standard",
        inference_geo: "global",
        use_cases: ["coding"],
        display_name: "GLM-5.3",
        context_length: 1_048_576,
        input_modalities: ["text"],
        aliases: ["accounts/fireworks/routers/glm-latest"],
        pricing: [
          { sku: "LLM input tokens (cached)", amount: "0.26", unit: "1M tokens" },
          { sku: "LLM input tokens (uncached)", amount: "1.4", unit: "1M tokens" },
          { sku: "LLM output tokens", amount: "4.4", unit: "1M tokens" },
        ],
        created: 1789000000,
      },
      {
        id: "accounts/fireworks/models/glm-5p3",
        object: "model",
        serverless_mode: "fast",
        inference_geo: "global",
        use_cases: ["coding"],
        display_name: "GLM-5.3",
        context_length: 1_048_576,
        input_modalities: ["text"],
        usage_identifier: "accounts/fireworks/routers/glm-5p3-fast",
        aliases: ["accounts/fireworks/routers/glm-fast-latest"],
        pricing: [{ sku: "LLM input tokens (uncached)", amount: "2.1", unit: "1M tokens" }, { sku: "LLM output tokens", amount: "6.6", unit: "1M tokens" }],
        created: 1789000000,
      },
      {
        id: "accounts/fireworks/models/minimax-m4",
        object: "model",
        serverless_mode: "standard",
        inference_geo: "global",
        use_cases: ["coding"],
        display_name: "MiniMax M4",
        context_length: 1_048_576,
        input_modalities: ["text", "image"],
        pricing: [{ sku: "LLM input tokens (uncached)", amount: "0.8", unit: "1M tokens" }, { sku: "LLM output tokens", amount: "3.1", unit: "1M tokens" }],
        created: 1791000000,
      },
      {
        id: "accounts/fireworks/models/qwen4-max",
        object: "model",
        serverless_mode: "standard",
        inference_geo: "global",
        display_name: "Qwen4 Max",
        context_length: 262_144,
        input_modalities: ["text"],
        pricing: [{ sku: "LLM input tokens (uncached)", amount: "2", unit: "1M tokens" }, { sku: "LLM output tokens", amount: "6", unit: "1M tokens" }],
        created: 1792000000,
      },
      { id: "firerouter/auto", object: "model", kind: "router", usage_identifier: "auto", display_name: "FireRouter Auto" },
    ],
  };

  test("reads the account's plan and limits the picker to Nexus Auto on plans without model choice", async () => {
    const { parseNexusPlans, planLimitsToAuto } = await import("./fireworks-nexus.js");
    expect(parseNexusPlans(plans("PRO", "ACTIVE", true))).toEqual({ tier: "PRO", state: "ACTIVE", catalogTier: "PRO", allowModelChoice: true });
    expect(parseNexusPlans(plans("PRO", "ACTIVE", false))).toEqual({ tier: "PRO", state: "ACTIVE", catalogTier: "PRO", allowModelChoice: false });
    expect(parseNexusPlans({ nexusPlans: [{ tier: "TEAMS", state: "ENDED" }, { tier: "PRO", state: "ACTIVE", allowModelChoice: true }] })).toMatchObject({
      tier: "PRO",
      catalogTier: "PRO",
      allowModelChoice: true,
    });
    expect(parseNexusPlans({ nexusPlans: [] })).toEqual({ tier: "", state: "", catalogTier: "", allowModelChoice: false });
    expect(() => parseNexusPlans({})).toThrow(/no nexusPlans array/);
    expect(planLimitsToAuto(parseNexusPlans(plans("PRO", "ACTIVE", false)))).toBe(true);
    expect(planLimitsToAuto(parseNexusPlans(plans("TEAMS", "ACTIVE", false)))).toBe(true);
    expect(planLimitsToAuto(parseNexusPlans(plans("PRO", "ACTIVE", true)))).toBe(false);
    expect(planLimitsToAuto(parseNexusPlans(plans("ENTERPRISE", "ACTIVE", false)))).toBe(false);
    expect(planLimitsToAuto(parseNexusPlans({ nexusPlans: [] }))).toBe(false);
    expect(planLimitsToAuto(undefined)).toBe(true);
  });

  test("reads the coding catalog, its aliases and mode routers, pricing, and capabilities", async () => {
    const { parseNexusCatalog, AUTO_MODEL, availableModels } = await import("./fireworks-nexus.js");
    const parsed = parseNexusCatalog(catalog, "fw_live_key", 1);
    expect(parsed.key).not.toContain("fw_live_key");
    expect(parsed.models.map((model) => model.id)).toEqual([
      "deepseek-flash-latest",
      "glm-latest",
      "glm-fast-latest",
      "minimax-m4",
      "deepseek-v4p1-flash-1017",
      "deepseek-v4p1-flash",
      "glm-5p3",
      "glm-5p3-fast",
    ]);
    const byId = new Map(parsed.models.map((model) => [model.id, model]));
    expect(byId.get("glm-5p3")).toMatchObject({
      name: "GLM-5.3",
      contextWindow: 1_048_576,
      input: ["text"],
      cost: { input: 1.4, output: 4.4, cacheRead: 0.26, cacheWrite: 0 },
    });
    expect(byId.get("minimax-m4")).toMatchObject({
      name: "MiniMax M4",
      input: ["text", "image"],
      cost: { input: 0.8, output: 3.1 },
      reasoning: true,
      efforts: ["low", "medium", "high"],
    });
    expect(byId.get("glm-fast-latest")?.cost).toMatchObject({ input: 2.1, output: 6.6 });
    // Nexus Auto is a static entry, not the catalog's router row, and leads the served list.
    expect(parsed.models.some((model) => model.id === "auto")).toBe(false);
    expect(availableModels(undefined)).toEqual([AUTO_MODEL]);
    expect(availableModels({ ...parsed, plan: { tier: "PRO", state: "ACTIVE", catalogTier: "PRO", allowModelChoice: true } }).map((model) => model.id)).toEqual([
      "auto",
      ...parsed.models.map((model) => model.id),
    ]);
    expect(availableModels({ ...parsed, plan: { tier: "PRO", state: "ACTIVE", catalogTier: "PRO", allowModelChoice: false } }).map((model) => model.id)).toEqual(["auto"]);
    expect(() => parseNexusCatalog({ object: "list" }, "k")).toThrow(/no data array/);
  });

  test("selects coding rows from the full catalog and gates Flex routers by the plan", async () => {
    const { availableModels, parseNexusCatalog, selectNexusCodingRows } = await import("./fireworks-nexus.js");
    const row = (id: string, mode: string, extra: Record<string, unknown> = {}) => ({
      id: `accounts/fireworks/models/${id}`,
      object: "model",
      serverless_mode: mode,
      inference_geo: "global",
      display_name: id,
      context_length: 1_048_576,
      input_modalities: ["text", "image"],
      pricing: [
        { sku: "LLM input tokens (uncached)", amount: "0.1", unit: "1M tokens" },
        { sku: "LLM output tokens", amount: "0.4", unit: "1M tokens" },
      ],
      created: 1790000000,
      ...extra,
    });
    const rows = [
      row("acme-code", "standard", { use_cases: ["coding"], display_name: "Acme Code" }),
      row("acme-code", "priority"),
      row("acme-code", "spot", { usage_identifier: "accounts/fireworks/routers/acme-code-spot" }),
      row("acme-code", "ultrafast", { usage_identifier: "accounts/fireworks/routers/acme-code-ultrafast" }),
      row("acme-code", "flex", {
        usage_identifier: "accounts/fireworks/routers/acme-code-flex",
        pricing: [
          { sku: "LLM input tokens (cached)", amount: "0", unit: "1M tokens" },
          { sku: "LLM input tokens (uncached)", amount: "0.05", unit: "1M tokens" },
          { sku: "LLM output tokens", amount: "0.4", unit: "1M tokens" },
        ],
      }),
      row("acme-code", "flex-spot", { usage_identifier: "accounts/fireworks/routers/acme-code-flex-spot" }),
      row("acme-other", "standard", { display_name: "Acme Other" }),
      row("acme-flex-only", "flex", { usage_identifier: "accounts/fireworks/routers/acme-flex-only-flex" }),
    ];
    expect(selectNexusCodingRows(rows).map((entry) => [entry.serverless_mode, entry.id])).toEqual([
      ["standard", "accounts/fireworks/models/acme-code"],
      ["ultrafast", "accounts/fireworks/models/acme-code"],
      ["flex", "accounts/fireworks/models/acme-code"],
    ]);
    const parsed = parseNexusCatalog({ data: rows }, "k", 1);
    expect(parsed.models.map((model) => [model.id, model.name, model.flex === true])).toEqual([
      ["acme-code-ultrafast", "Acme Code Ultra-fast", false],
      ["acme-code", "Acme Code", false],
      ["acme-code-flex", "Acme Code Flex", true],
    ]);
    expect(parsed.models.find((model) => model.id === "acme-code-flex")?.cost).toEqual({ input: 0.05, output: 0.4, cacheRead: 0, cacheWrite: 0 });
    expect(availableModels({ ...parsed, plan: { tier: "PRO", state: "ACTIVE", catalogTier: "PRO", allowModelChoice: true } }).map((model) => model.id)).toEqual([
      "auto",
      "acme-code-ultrafast",
      "acme-code",
      "acme-code-flex",
    ]);
    expect(availableModels({ ...parsed, plan: { tier: "ENTERPRISE", state: "ACTIVE", catalogTier: "ENTERPRISE", allowModelChoice: false } }).map((model) => model.id)).toEqual([
      "auto",
      "acme-code-ultrafast",
      "acme-code",
    ]);
    expect(availableModels({ ...parsed, plan: { tier: "PRO", state: "ACTIVE", catalogTier: "PRO", allowModelChoice: false } }).map((model) => model.id)).toEqual(["auto"]);

    // A catalog with no use_cases tags keeps every row except Flex Spot.
    const untagged = rows.map((entry) => {
      const copy: Record<string, unknown> = { ...entry };
      delete copy.use_cases;
      return copy;
    });
    expect(selectNexusCodingRows(untagged).map((entry) => [entry.serverless_mode, entry.id])).toEqual([
      ["standard", "accounts/fireworks/models/acme-code"],
      ["priority", "accounts/fireworks/models/acme-code"],
      ["spot", "accounts/fireworks/models/acme-code"],
      ["ultrafast", "accounts/fireworks/models/acme-code"],
      ["flex", "accounts/fireworks/models/acme-code"],
      ["standard", "accounts/fireworks/models/acme-other"],
      ["flex", "accounts/fireworks/models/acme-flex-only"],
    ]);
  });

  test("builds pi-ai models for Nexus Auto, known Fireworks models, and unknown new ones", async () => {
    const { AUTO_MODEL, nexusPiModel, nexusThinkingLevelMap, parseNexusCatalog } = await import("./fireworks-nexus.js");
    const parsed = parseNexusCatalog(catalog, "k", 1);
    const byId = new Map(parsed.models.map((model) => [model.id, nexusPiModel(model)]));
    const auto = nexusPiModel(AUTO_MODEL);
    expect(auto).toMatchObject({
      id: "auto",
      name: "Nexus Auto",
      provider: "fireworks-nexus",
      api: "openai-completions",
      baseUrl: "https://api.fireworks.ai/inference/v1",
      contextWindow: 1_048_575,
      maxTokens: 131_072,
      input: ["text", "image"],
      reasoning: true,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      compat: {
        supportsStore: false,
        supportsDeveloperRole: false,
        supportsReasoningEffort: true,
        maxTokensField: "max_tokens",
        requiresReasoningContentOnAssistantMessages: true,
        thinkingFormat: "openai",
      },
    });
    expect(auto.thinkingLevelMap).toEqual({ off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" });
    // Known models keep pi-ai's Fireworks wire and compatibility flags; unknown ones use Chat Completions.
    expect(byId.get("deepseek-flash-latest")).toMatchObject({ provider: "fireworks-nexus", api: "anthropic-messages", baseUrl: "https://api.fireworks.ai/inference" });
    expect(byId.get("glm-latest")).toMatchObject({ provider: "fireworks-nexus", api: "openai-completions", baseUrl: "https://api.fireworks.ai/inference/v1" });
    expect(byId.get("glm-latest")?.compat).toMatchObject({ supportsStore: false, sendSessionAffinityHeaders: true });
    expect(byId.get("minimax-m4")).toMatchObject({
      provider: "fireworks-nexus",
      api: "anthropic-messages",
      baseUrl: "https://api.fireworks.ai/inference",
      contextWindow: 1_048_576,
      maxTokens: 262_144,
      input: ["text", "image"],
      reasoning: true,
      compat: {
        allowEmptySignature: true,
        forceAdaptiveThinking: true,
        sendSessionAffinityHeaders: true,
      },
    });
    expect(byId.get("minimax-m4")?.thinkingLevelMap).toEqual({ off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" });
    const unknown = nexusPiModel({
      id: "acme-new-model",
      name: "Acme New Model",
      contextWindow: 1_048_576,
      maxTokens: 131_072,
      input: ["text", "image"],
      cost: { input: 0.2, output: 0.8, cacheRead: 0.05, cacheWrite: 0 },
      reasoning: true,
      efforts: ["none", "low", "high"],
    });
    expect(unknown).toMatchObject({
      provider: "fireworks-nexus",
      api: "openai-completions",
      baseUrl: "https://api.fireworks.ai/inference/v1",
      contextWindow: 1_048_576,
      maxTokens: 131_072,
      input: ["text", "image"],
      reasoning: true,
      compat: { supportsStore: false, supportsReasoningEffort: true, maxTokensField: "max_tokens" },
    });
    expect(unknown.thinkingLevelMap).toEqual({ off: "none", minimal: null, low: "low", medium: null, high: "high", xhigh: null, max: null });
    expect(nexusThinkingLevelMap({ efforts: ["none", "low", "high"] })).toEqual({
      off: "none",
      minimal: null,
      low: "low",
      medium: null,
      high: "high",
      xhigh: null,
      max: null,
    });
  });

  test("gives a new model its known Fireworks family's reasoning levels", async () => {
    const { nexusPiModel, parseNexusCatalog } = await import("./fireworks-nexus.js");
    const parsed = parseNexusCatalog(
      {
        data: [
          {
            id: "accounts/fireworks/models/deepseek-v4p1-flash-1214",
            serverless_mode: "standard",
            inference_geo: "global",
            display_name: "DeepSeek V4.1 Flash 1214",
            context_length: 1_048_576,
            input_modalities: ["text", "image"],
            pricing: [{ sku: "LLM input tokens (uncached)", amount: "0.15", unit: "1M tokens" }, { sku: "LLM output tokens", amount: "0.6", unit: "1M tokens" }],
            created: 1797258981,
          },
          {
            id: "accounts/fireworks/models/deepseek-v4p1-flash-1214",
            serverless_mode: "ultrafast",
            inference_geo: "global",
            display_name: "DeepSeek V4.1 Flash 1214",
            context_length: 1_048_576,
            input_modalities: ["text", "image"],
            usage_identifier: "accounts/fireworks/routers/deepseek-v4p1-flash-1214-ultrafast",
            pricing: [{ sku: "LLM input tokens (uncached)", amount: "0.375", unit: "1M tokens" }, { sku: "LLM output tokens", amount: "1.5", unit: "1M tokens" }],
            created: 1797258981,
          },
        ],
      },
      "k",
      1,
    );
    const byId = new Map(parsed.models.map((model) => [model.id, nexusPiModel(model)]));
    for (const id of ["deepseek-v4p1-flash-1214", "deepseek-v4p1-flash-1214-ultrafast"]) {
      expect(byId.get(id)?.thinkingLevelMap).toEqual({ off: "none", minimal: null, low: "low", medium: null, high: "high", xhigh: null, max: "max" });
    }
  });

  test("reads the monthly and 5-hour usage windows, plan label, and reset times", async () => {
    const { fireworksNexusUsage, quotaSupported } = await import("./quota.js");
    const usage = {
      monthly: { usedPercent: 0.0350985, startTime: "2026-12-20T00:00:00Z", endTime: "2026-12-28T00:00:00Z" },
      rollingWindow: { usedPercent: 0.1754925, startTime: "2026-12-20T11:38:09Z", endTime: "2026-12-20T16:38:09Z" },
      overageStatus: "OVERAGE_STATUS_DISABLED",
    };
    expect(fireworksNexusUsage(usage, plans("PRO", "ACTIVE", true))).toEqual({
      planLabel: "Pro",
      windows: [
        { id: "monthly", label: "Monthly limit", shortLabel: "mo", usedPct: 0.0350985, limited: false, resetsAt: "2026-12-28T00:00:00.000Z" },
        { id: "rolling", label: "5-hour limit", shortLabel: "5h", usedPct: 0.1754925, limited: false, resetsAt: "2026-12-20T16:38:09.000Z", durationSeconds: 18_000 },
      ],
    });
    expect(fireworksNexusUsage({ ...usage, monthly: { usedPercent: 100.2 }, rollingWindow: { usedPercent: 100 } }, plans("TEAMS", "ACTIVE", false))).toMatchObject({
      planLabel: "Team",
      windows: [{ id: "monthly", usedPct: 100, limited: true }, { id: "rolling", usedPct: 100, limited: true }],
    });
    expect(fireworksNexusUsage({ ...usage, overageStatus: "OVERAGE_STATUS_ACTIVE", monthly: { usedPercent: 120 } }, plans("ENTERPRISE", "ACTIVE", false))).toMatchObject({
      planLabel: "Enterprise",
      windows: [{ id: "monthly", usedPct: 100, limited: false }, { id: "rolling", limited: false }],
    });
    expect(fireworksNexusUsage({ monthly: { usedPercent: 12.5 } })).toEqual({
      windows: [{ id: "monthly", label: "Monthly limit", shortLabel: "mo", usedPct: 12.5, limited: false }],
    });
    expect(fireworksNexusUsage(usage, { nexusPlans: "bad" })).toEqual({
      windows: [
        { id: "monthly", label: "Monthly limit", shortLabel: "mo", usedPct: 0.0350985, limited: false, resetsAt: "2026-12-28T00:00:00.000Z" },
        { id: "rolling", label: "5-hour limit", shortLabel: "5h", usedPct: 0.1754925, limited: false, resetsAt: "2026-12-20T16:38:09.000Z", durationSeconds: 18_000 },
      ],
    });
    expect(quotaSupported("fireworks-nexus")).toBe(true);
  });
});

describe("Vercel Token Pass", () => {
  test("lists the featured models in Vercel's order", async () => {
    const { availableModels } = await import("./vercel-token-pass.js");
    expect(availableModels().map((model) => model.id)).toEqual([
      "moonshotai/kimi-k3",
      "moonshotai/kimi-k3.1-pro",
      "zai/glm-5.3",
      "zai/glm-5.3-flash",
      "deepseek/deepseek-v4.1-flash",
      "deepseek/deepseek-v4.1-flash-1017",
      "deepseek/deepseek-v4.1-flash-1214",
      "amazon/ergo-1.0",
    ]);
  });

  test("builds pi-ai models for installed and new Token Pass models", async () => {
    const { availableModels, vercelTokenPassPiModel, vercelTokenPassThinkingLevelMap } = await import("./vercel-token-pass.js");
    const byId = new Map(availableModels().map((model) => [model.id, vercelTokenPassPiModel(model)]));
    expect(byId.get("zai/glm-5.3")).toMatchObject({
      id: "zai/glm-5.3",
      name: "GLM 5.3",
      provider: "vercel-token-pass",
      api: "anthropic-messages",
      baseUrl: "https://ai-gateway.vercel.sh",
      contextWindow: 1_000_000,
      maxTokens: 1_000_000,
      input: ["text"],
      reasoning: true,
      compat: { allowEmptySignature: true },
    });
    expect(byId.get("zai/glm-5.3")?.thinkingLevelMap).toEqual({
      off: null,
      minimal: null,
      low: "low",
      medium: null,
      high: "high",
      xhigh: null,
      max: "max",
    });
    // pi-ai's installed Vercel catalog does not list this snapshot; the fallback keeps the same wire.
    expect(byId.get("deepseek/deepseek-v4.1-flash-1214")).toMatchObject({
      id: "deepseek/deepseek-v4.1-flash-1214",
      provider: "vercel-token-pass",
      api: "anthropic-messages",
      baseUrl: "https://ai-gateway.vercel.sh",
      contextWindow: 1_048_576,
      maxTokens: 262_144,
      input: ["text", "image"],
      reasoning: true,
      cost: { input: 0.25, output: 1, cacheRead: 0.005, cacheWrite: 0 },
      compat: { allowEmptySignature: true },
    });
    expect(byId.get("deepseek/deepseek-v4.1-flash-1214")?.thinkingLevelMap).toEqual({
      off: "none",
      minimal: null,
      low: "low",
      medium: null,
      high: "high",
      xhigh: null,
      max: "max",
    });
    expect(vercelTokenPassThinkingLevelMap({ efforts: ["low", "medium", "high", "xhigh", "max"] })).toEqual({
      off: null,
      minimal: null,
      low: "low",
      medium: "medium",
      high: "high",
      xhigh: "xhigh",
      max: "max",
    });
  });

  test("reads the monthly allowance, 5-hour window, and credit fallbacks", async () => {
    const { vercelTokenPassUsage, quotaSupported } = await import("./quota.js");
    const usage = {
      balance: "95.50",
      token_pass: {
        granted: "5",
        remaining: "4",
        resets_at: "2027-01-18T08:00:00.000Z",
        window: {
          limit: "1",
          used: "0.2",
          started_at: "2026-12-19T07:00:00.000Z",
          resets_at: "2026-12-19T12:00:00.000Z",
        },
      },
      total_used: "1",
    };
    expect(vercelTokenPassUsage(usage)).toEqual({
      windows: [
        { id: "monthly", label: "Monthly limit", shortLabel: "mo", usedPct: 20, limited: false, summary: true, resetsAt: "2027-01-18T08:00:00.000Z" },
        { id: "rolling", label: "5-hour limit", shortLabel: "5h", usedPct: 20, limited: false, resetsAt: "2026-12-19T12:00:00.000Z", durationSeconds: 18_000 },
      ],
    });
    // Without the undocumented granted field, the documented 20% window limit recovers the monthly grant.
    expect(vercelTokenPassUsage({ token_pass: { remaining: "4", resets_at: "2027-01-18T08:00:00.000Z", window: { limit: "1", used: "0" } } })).toEqual({
      windows: [
        { id: "monthly", label: "Monthly limit", shortLabel: "mo", usedPct: 20, limited: false, summary: true, resetsAt: "2027-01-18T08:00:00.000Z" },
        { id: "rolling", label: "5-hour limit", shortLabel: "5h", usedPct: 0, limited: false, durationSeconds: 18_000 },
      ],
    });
    // Token Pass Plus has no 5-hour window.
    expect(vercelTokenPassUsage({ token_pass: { granted: "20", remaining: "12", resets_at: "2027-01-18T08:00:00.000Z", window: null } })).toMatchObject({
      windows: [{ id: "monthly", usedPct: 40, limited: false }],
    });
    expect(vercelTokenPassUsage({ token_pass: { granted: "5", remaining: "0", window: { limit: "1", used: "1" } } })).toMatchObject({
      windows: [
        { id: "monthly", usedPct: 100, limited: true },
        { id: "rolling", usedPct: 100, limited: true },
      ],
    });
    // Without a readable percentage, the pass's remaining credit is shown in dollars.
    expect(vercelTokenPassUsage({ token_pass: { remaining: "3.5", window: null } })).toEqual({
      windows: [],
      balances: [{ id: "token-pass", label: "Token Pass credit", remaining: 3.5, unit: "usd" }],
    });
    // A team without Token Pass still sees its AI Gateway credit balance.
    expect(vercelTokenPassUsage({ balance: "95.50", token_pass: null })).toEqual({
      windows: [],
      balances: [{ id: "credits", label: "AI Gateway credits", remaining: 95.5, unit: "usd" }],
    });
    expect(() => vercelTokenPassUsage(null)).toThrow(/credits object/);
    expect(() => vercelTokenPassUsage({ token_pass: null })).toThrow(/Token Pass or AI Gateway credits/);
    expect(quotaSupported("vercel-token-pass")).toBe(true);
  });
});

describe("RouterPlus Pass", () => {
  test("lists the Pass model with its limits, cost, and reasoning levels", async () => {
    const { availableModels, routerPlusPassPiModel, routerPlusPassThinkingLevelMap } = await import("./routerplus-pass.js");
    expect(availableModels().map((model) => model.id)).toEqual(["deepseek/deepseek-v4.1-flash-1214"]);
    expect(routerPlusPassPiModel(availableModels()[0]!)).toMatchObject({
      id: "deepseek/deepseek-v4.1-flash-1214",
      name: "DeepSeek V4.1 Flash 1214",
      provider: "routerplus-pass",
      api: "openai-completions",
      baseUrl: "https://api.routerplus.com/v1",
      contextWindow: 1_048_576,
      maxTokens: 393_216,
      input: ["text", "image"],
      reasoning: true,
      cost: { input: 0.3, output: 1.2, cacheRead: 0.006, cacheWrite: 0 },
      compat: {
        supportsStore: false,
        supportsDeveloperRole: false,
        supportsReasoningEffort: true,
        maxTokensField: "max_tokens",
        supportsStrictMode: false,
      },
    });
    expect(routerPlusPassPiModel(availableModels()[0]!)?.thinkingLevelMap).toEqual({
      off: "none",
      minimal: null,
      low: "low",
      medium: null,
      high: "high",
      xhigh: null,
      max: "max",
    });
    expect(routerPlusPassThinkingLevelMap({ efforts: ["low", "medium", "high", "xhigh", "max"] })).toEqual({
      off: null,
      minimal: null,
      low: "low",
      medium: "medium",
      high: "high",
      xhigh: "xhigh",
      max: "max",
    });
  });
});
