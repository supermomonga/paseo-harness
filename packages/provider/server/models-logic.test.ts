import { describe, expect, test } from "bun:test";
import type { ProviderRow } from "../shared/models.js";
import {
  addableProvider,
  adoptChosen,
  adoptPicked,
  catalogLayout,
  chosenPicked,
  chosenProblem,
  commandCodeCandidates,
  changedLevelValue,
  defaultPicked,
  deleteCredentialRef,
  formatCapacity,
  initialEfforts,
  keyView,
  layoutOf,
  listedProvider,
  modelFailure,
  newModelRow,
  nextLevel,
  parseCapacity,
  pathOps,
  planApply,
  reasoningRowFailure,
  removal,
  retryFailure,
  routeCheck,
  switchRetryMode,
  type KeyDraft,
  type RetryMode,
} from "../shared/models-logic.js";
import { apiKeyFailure, deriveKeyRef, endpointFailure } from "../shared/provider-rules.js";

const row = (patch: Partial<ProviderRow>): ProviderRow => ({
  provider: "openai",
  displayName: "openai",
  settingsNs: "llm-pi-ai",
  settingsPath: ["providers", "openai"],
  active: false,
  configured: false,
  removable: false,
  profile: {},
  ...patch,
});

describe("settings operations", () => {
  test("objects are diffed by leaf, arrays and scalars set whole, removed keys unset", () => {
    const before = { apiKeyEnv: "OPENAI_API_KEY", models: [{ id: "a" }], retryPolicy: { mode: "normal", maxRetries: 3 }, baseURL: "x" };
    const after = { apiKeyEnv: "OPENAI_API_KEY", models: [{ id: "b" }], retryPolicy: { mode: "normal", maxRetries: 2, backoff: { initialDelayMs: 1 } } };
    expect(pathOps(["providers", "openai"], before, after)).toEqual([
      { op: "set", path: ["providers", "openai", "models"], value: [{ id: "b" }] },
      { op: "set", path: ["providers", "openai", "retryPolicy", "maxRetries"], value: 2 },
      { op: "set", path: ["providers", "openai", "retryPolicy", "backoff", "initialDelayMs"], value: 1 },
      { op: "unset", path: ["providers", "openai", "baseURL"] },
    ]);
  });

  test("typing a key on a catalog route names the derived reference, then stores the key", () => {
    const target = row({ nativeAuth: { env: ["OPENAI_API_KEY"], oauth: true } });
    const key: KeyDraft = { kind: "typed", text: " sk-1 " };
    const view = keyView({ layout: "pi-ai", row: target, draft: {}, effective: undefined, base: undefined, key });
    const plan = planApply({ layout: "pi-ai", row: target, draft: {}, committed: undefined, effective: undefined, base: undefined, key, view });
    expect(plan.steps).toEqual([
      { kind: "settings", ns: "llm-pi-ai", ops: [{ op: "set", path: ["providers", "openai", "apiKeyEnv"], value: "OPENAI_API_KEY" }] },
      { kind: "credential.set", ref: "OPENAI_API_KEY", value: "sk-1" },
    ]);
  });

  test("adding a catalog route without a key materializes an empty profile", () => {
    const target = row({ nativeAuth: { env: ["OPENAI_API_KEY"], oauth: true } });
    const key: KeyDraft = { kind: "untouched" };
    const view = keyView({ layout: "pi-ai", row: target, draft: {}, effective: undefined, base: undefined, key });
    const plan = planApply({ layout: "pi-ai", row: target, draft: {}, committed: undefined, effective: undefined, base: undefined, key, view });
    expect(plan.steps).toEqual([{ kind: "settings", ns: "llm-pi-ai", ops: [{ op: "set", path: ["providers", "openai"], value: {} }] }]);
  });

  test("removing a saved derived key on a catalog route also drops apiKeyEnv, key first", () => {
    const saved = { configured: true, writable: true, source: "file", masked: "sk-ab••••1234" };
    const target = row({ configured: true, apiKeyEnv: "OPENAI_API_KEY", credential: saved, credentialChecks: { OPENAI_API_KEY: saved }, nativeAuth: { env: ["OPENAI_API_KEY"], oauth: true } });
    const stored = { apiKeyEnv: "OPENAI_API_KEY" };
    const untouched = keyView({ layout: "pi-ai", row: target, draft: stored, effective: stored, base: undefined, key: { kind: "untouched" } });
    expect(untouched.saved).toMatchObject({ ref: "OPENAI_API_KEY" });
    expect(untouched.placeholder).toBe("sk-ab••••1234");
    // The field shows the saved key, so no line repeats it, as on dsh's Models page.
    expect(untouched.hint).toBeUndefined();
    const unpreviewed = { ...saved, masked: undefined };
    const blind = keyView({ layout: "pi-ai", row: { ...target, credential: unpreviewed, credentialChecks: { OPENAI_API_KEY: unpreviewed } }, draft: stored, effective: stored, base: undefined, key: { kind: "untouched" } });
    expect(blind.placeholder).toBe("••••••••");
    const key: KeyDraft = { kind: "removal", ref: "OPENAI_API_KEY", applied: false };
    const view = keyView({ layout: "pi-ai", row: target, draft: stored, effective: stored, base: undefined, key });
    expect(view.clearsDerivedRef).toBe(true);
    // Only a removal that must be applied again gets a line.
    expect(view.hint).toBeUndefined();
    expect(keyView({ layout: "pi-ai", row: target, draft: stored, effective: stored, base: undefined, key: { ...key, applied: true } }).hint?.tone).toBe("notice");
    const plan = planApply({ layout: "pi-ai", row: target, draft: stored, committed: stored, effective: stored, base: undefined, key, view });
    expect(plan.steps).toEqual([
      { kind: "credential.unset", ref: "OPENAI_API_KEY" },
      { kind: "settings", ns: "llm-pi-ai", ops: [{ op: "unset", path: ["providers", "openai", "apiKeyEnv"] }] },
    ]);
  });

  test("a Gemini route without a key cannot be applied", () => {
    const view = keyView({ layout: "pi-ai", row: row({ declared: true }), draft: { api: "google-generative-ai" }, effective: {}, base: undefined, key: { kind: "untouched" } });
    expect(view.failure).toEqual({ text: "Enter an API key to continue.", requirement: true });
  });

  test("environment keys are ignored; only a stored key is shown", () => {
    const env = { configured: true, writable: true, source: "env" };
    const detected = keyView({
      layout: "pi-ai",
      row: row({ apiKeyEnv: "CC_KEY", credential: env, credentialChecks: { CC_KEY: env } }),
      draft: {},
      effective: { apiKeyEnv: "CC_KEY" },
      base: undefined,
      key: { kind: "untouched" },
    });
    expect(detected.hint).toBeUndefined();
    expect(detected.saved).toBeUndefined();
    expect(detected.placeholder).toBe("Enter your API key");
    const missing = keyView({
      layout: "pi-ai",
      row: row({ nativeAuth: { env: ["OPENAI_API_KEY"], oauth: true }, credentialChecks: { OPENAI_API_KEY: { configured: false, writable: true } } }),
      draft: {},
      effective: undefined,
      base: undefined,
      key: { kind: "untouched" },
    });
    expect(missing.hint).toBeUndefined();
    expect(missing.placeholder).toBe("Enter your API key");
  });

  test("deleting removes the stored key only when it is the derived one in the store", () => {
    const stored = { configured: true, writable: true, source: "file" };
    expect(deleteCredentialRef(row({ provider: "acme", apiKeyEnv: "ACME_API_KEY", credential: stored }))).toBe("ACME_API_KEY");
    expect(deleteCredentialRef(row({ provider: "acme", apiKeyEnv: "SHARED_KEY", credential: stored }))).toBeUndefined();
    expect(deleteCredentialRef(row({ provider: "acme", apiKeyEnv: "ACME_API_KEY", credential: { configured: true, writable: true, source: "env" } }))).toBeUndefined();
  });
});

describe("fields", () => {
  test("keys, routes, endpoints, and capacities", () => {
    expect(apiKeyFailure("")).toBeUndefined();
    expect(apiKeyFailure("   ")).toBe("keyBlank");
    expect(apiKeyFailure("OPENAI_API_KEY=sk-1")).toBe("keyIllegalCharacters");
    expect(apiKeyFailure('"sk-1"')).toBe("keyIllegalCharacters");
    expect(apiKeyFailure("sk-abc_DEF==")).toBeUndefined();
    expect(deriveKeyRef("minimax-cn")).toBe("MINIMAX_CN_API_KEY");
    expect(routeCheck("Acme", []).error).toBeDefined();
    expect(routeCheck("acme-gw", ["acme-gw"]).error).toBe("A provider already uses this ID.");
    expect(routeCheck("acme-gw2", []).error).toBeUndefined();
    expect(endpointFailure("ftp://x")).toBeDefined();
    expect(endpointFailure("http://127.0.0.1:8080/v1")).toBeUndefined();
    expect(parseCapacity("128K")).toBe(128_000);
    expect(parseCapacity("1.5k")).toBe(1_500);
    expect(parseCapacity("")).toBeUndefined();
    expect(parseCapacity("1,000")).toBeNaN();
    expect(formatCapacity(1_000_000)).toBe("1M");
    expect(formatCapacity(200_000)).toBe("200K");
    expect(formatCapacity(1_048_576)).toBe("1048576");
  });

  test("model rows", () => {
    expect(modelFailure([{ id: "a" }, { id: " a " }])).toBe("Model 2: Model ID must be unique.");
    expect(modelFailure([{ id: "a", contextWindow: Number.NaN }])).toBe("Model 1: Context window must be a positive count, like 131072, 256K, or 1M.");
    expect(modelFailure([{ id: "a", name: "" }])).toBe("Model 1: Display name cannot be empty.");
    expect(modelFailure([{ id: "a", maxTokens: 8192 }])).toBeUndefined();
    expect(newModelRow("deepseek")).toEqual({ id: "", inputModalities: ["text", "image"] });
    expect(newModelRow("pi-ai")).toEqual({ id: "" });
  });

  test("reasoning levels", () => {
    const all = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
    // Off is left to the user: only a model that can stop reasoning declares it.
    expect(initialEfforts(all)).toEqual({ low: "low", medium: "medium", high: "high" });
    expect(initialEfforts(["minimal", "low", "medium", "high"])).toEqual({ low: "low", medium: "medium", high: "high" });
    expect(nextLevel(["off", "low", "medium", "high"], all)).toBe("xhigh");
    expect(changedLevelValue("low", "LOW-1", "high", false)).toBe("LOW-1");
    expect(changedLevelValue("low", "LOW-1", "off", false)).toBeNull();
    expect(reasoningRowFailure({ off: null }, all, false)).toBe("Add at least one level besides Off, or turn reasoning levels off.");
    expect(reasoningRowFailure({ off: "none", high: "high" }, all, false)).toBeUndefined();
    expect(reasoningRowFailure({ low: "" }, all, false)).toBe("Every level besides Off needs an API value, and no value can be empty.");
    expect(reasoningRowFailure({ max: "max" }, ["minimal", "low", "medium", "high"], true)).toBeDefined();
  });

  test("the model picker keeps unlisted rows and appends checked candidates", () => {
    const rows = [{ id: "a", name: "Mine" }, { id: "b" }, { id: "local" }];
    const candidates = [{ id: "a", name: "A" }, { id: "b" }, { id: "c", contextWindow: 1000, inputModalities: ["text", "image"] }];
    expect([...defaultPicked(rows, candidates)]).toEqual(["a", "b"]);
    expect([...defaultPicked([], candidates)]).toEqual(["a", "b", "c"]);
    expect(adoptPicked(rows, candidates, new Set(["a", "c"]))).toEqual([{ id: "a", name: "Mine" }, { id: "local" }, { id: "c", contextWindow: 1000, input: ["text", "image"] }]);
  });

  test("retry policies", () => {
    const backoff = {
      key: "backoff",
      kind: "group" as const,
      fields: [
        { key: "initialDelayMs", kind: "number" as const, min: Number.MIN_VALUE, max: 2147483647, default: 500 },
        { key: "maxDelayMs", kind: "number" as const, min: Number.MIN_VALUE, max: 2147483647, default: 10000 },
      ],
    };
    const modes: RetryMode[] = [
      { mode: "normal", fields: [{ key: "maxRetries", kind: "number", min: 0, integer: true, default: 5 }, backoff] },
      { mode: "always", fields: [backoff] },
    ];
    expect(retryFailure(undefined, modes, undefined)).toBeUndefined();
    expect(retryFailure({ mode: "normal", maxRetries: 1.5 }, modes, undefined)).toEqual({ path: ["maxRetries"], message: "Enter a whole number." });
    expect(retryFailure({ mode: "normal", backoff: { initialDelayMs: 0 } }, modes, undefined)?.message).toBe("Must be greater than 0.");
    expect(retryFailure({ mode: "always", backoff: { initialDelayMs: 20000 } }, modes, undefined)).toEqual({
      path: ["backoff", "initialDelayMs"],
      message: "Initial delay cannot exceed max delay.",
    });
    expect(switchRetryMode({ mode: "normal", maxRetries: 2, backoff: { maxDelayMs: 3 } }, modes[1]!)).toEqual({ mode: "always", backoff: { maxDelayMs: 3 } });
  });
});

describe("the official DeepSeek route", () => {
  const namespaces = { "llm-deepseek": {}, "llm-pi-ai": {} };
  const official = (patch: Partial<ProviderRow>) =>
    row({ provider: "deepseek-official", displayName: "DeepSeek", settingsNs: "llm-deepseek", settingsPath: [], configured: true, active: true, apiKeyEnv: "DEEPSEEK_API_KEY", ...patch });

  test("is offered by Add provider until it has a key, then listed", () => {
    const keyless = official({ credential: { configured: false, writable: true }, profile: { user: {} } });
    expect(listedProvider(keyless, namespaces)).toBe(false);
    expect(addableProvider(keyless, namespaces)).toBe(true);
    const keyed = official({ credential: { configured: true, writable: true, source: "file" }, profile: { user: {} } });
    expect(listedProvider(keyed, namespaces)).toBe(true);
    expect(addableProvider(keyed, namespaces)).toBe(false);
    const customized = official({ credential: { configured: false, writable: true }, profile: { user: { baseURL: "https://x" } } });
    expect(listedProvider(customized, namespaces)).toBe(true);
    const fromEnv = official({ credential: { configured: true, writable: true, source: "env" }, profile: { user: {} } });
    expect(listedProvider(fromEnv, namespaces)).toBe(false);
    expect(addableProvider(fromEnv, namespaces)).toBe(true);
  });

  test("deleting removes its stored key and resets its settings, but not a key from the environment", () => {
    const stored = official({ credential: { configured: true, writable: true, source: "file" }, profile: { user: { baseURL: "https://x", models: [] } } });
    expect(removal(stored)?.steps).toEqual([
      { kind: "credential.unset", ref: "DEEPSEEK_API_KEY" },
      { kind: "settings", ns: "llm-deepseek", ops: [{ op: "unset", path: ["baseURL"] }, { op: "unset", path: ["models"] }] },
    ]);
    const fromEnv = official({ credential: { configured: true, writable: true, source: "env" }, profile: { user: {} } });
    expect(removal(fromEnv)).toBeUndefined();
  });

  test("an added catalog provider deletes with its derived key", () => {
    const added = row({ provider: "groq", settingsPath: ["providers", "groq"], configured: true, removable: true, apiKeyEnv: "GROQ_API_KEY", credential: { configured: true, writable: true, source: "file" } });
    expect(removal(added)?.steps).toEqual([
      { kind: "credential.unset", ref: "GROQ_API_KEY" },
      { kind: "settings", ns: "llm-pi-ai", ops: [{ op: "unset", path: ["providers", "groq"] }] },
    ]);
  });
});

describe("Command Code's model choice", () => {
  const models = [
    { id: "a", name: "A", zdr: true, included: true },
    { id: "b", name: "B", zdr: false, included: true },
    { id: "c", name: "C", zdr: true, included: false, needsPlan: "Pro" },
    { id: "d", name: "D", zdr: true, included: true },
  ];

  test("offers the models the plan includes, and only ZDR-capable ones when asked", () => {
    expect(commandCodeCandidates(models, false).map((candidate) => candidate.id)).toEqual(["a", "b", "d"]);
    expect(commandCodeCandidates(models, true).map((candidate) => candidate.id)).toEqual(["a", "d"]);
  });

  test("opens with the chosen models checked, or all of them", () => {
    const candidates = commandCodeCandidates(models, false);
    expect([...chosenPicked([], candidates)]).toEqual(["a", "b", "d"]);
    expect([...chosenPicked(["d", "c"], candidates)]).toEqual(["d"]);
  });

  test("keeps the chosen order and appends newly checked models", () => {
    const candidates = commandCodeCandidates(models, false);
    expect(adoptChosen([], candidates, new Set(["a", "b", "d"]))).toBeUndefined();
    expect(adoptChosen([], candidates, new Set(["d", "a"]))).toEqual(["a", "d"]);
    expect(adoptChosen(["d", "c"], candidates, new Set(["d", "b"]))).toEqual(["d", "b"]);
    // Checking every model from an explicit list keeps it explicit.
    expect(adoptChosen(["d"], candidates, new Set(["a", "b", "d"]))).toEqual(["d", "a", "b"]);
  });

  test("says why a chosen model is not listed", () => {
    expect(chosenProblem("a", models, true)).toBeUndefined();
    expect(chosenProblem("b", models, true)).toBe("Not listed: no zero data retention");
    expect(chosenProblem("c", models, false)).toBe("Not listed: needs the Pro plan or higher");
    expect(chosenProblem("x", models, false)).toBe("Not in Command Code's catalog");
    expect(chosenProblem("x", undefined, false)).toBeUndefined();
    expect(chosenProblem("x", models, false, "sakura-ai-engine")).toBe("Not in Sakura AI Engine's model list");
    expect(chosenProblem("x", models, false, "mistral-vibe")).toBe("Not in Mistral Vibe's model list");
    expect(chosenProblem("x", models, false, "fireworks-nexus")).toBe("Not in Fireworks Nexus's model list");
    expect(chosenProblem("x", models, false, "vercel-token-pass")).toBe("Not in Vercel Token Pass's model list");
    expect(chosenProblem("x", models, false, "routerplus-pass")).toBe("Not in RouterPlus Pass's model list");
  });

  test("recognizes the bundled catalog routes", () => {
    expect(layoutOf("llm-sakura-ai-engine")).toBe("sakura-ai-engine");
    expect(catalogLayout("sakura-ai-engine")).toBe(true);
    expect(layoutOf("llm-mistral-vibe")).toBe("mistral-vibe");
    expect(catalogLayout("mistral-vibe")).toBe(true);
    expect(layoutOf("llm-fireworks-nexus")).toBe("fireworks-nexus");
    expect(catalogLayout("fireworks-nexus")).toBe(true);
    expect(layoutOf("llm-vercel-token-pass")).toBe("vercel-token-pass");
    expect(catalogLayout("vercel-token-pass")).toBe(true);
    expect(layoutOf("llm-routerplus-pass")).toBe("routerplus-pass");
    expect(catalogLayout("routerplus-pass")).toBe(true);
  });
});

describe("subscription usage", () => {
  test("polls when the interval has passed since the last reading", async () => {
    const { pollDue } = await import("./quota.js");
    expect(pollDue(10 * 60_000, 0, 10)).toBe(true);
    expect(pollDue(10 * 60_000 - 1, 0, 10)).toBe(false);
  });

  test("keeps the newer reading and maps it to Paseo's usage display", async () => {
    const { QuotaStore, usageReport } = await import("./quota.js");
    const store = new QuotaStore();
    const windows = [
      { id: "rolling", label: "5-hour limit", shortLabel: "5h", usedPct: 85, limited: false, resetsAt: "2026-11-30T01:00:00.000Z", durationSeconds: 18000 },
      { id: "weekly", label: "Weekly limit", shortLabel: "wk", usedPct: 100, limited: true },
    ];
    store.update({ provider: "opencode-go", observedAt: "2026-11-30T00:10:00.000Z", result: { status: "available", windows } });
    store.update({ provider: "opencode-go", observedAt: "2026-11-30T00:05:00.000Z", result: { status: "error", message: "old" } });
    expect(store.get("opencode-go")?.result.status).toBe("available");
    const report = usageReport(store.get("opencode-go")!);
    expect(report).toMatchObject({ status: "available", observedAt: "2026-11-30T00:10:00.000Z" });
    if (report.status !== "available") throw new Error("unreachable");
    expect(report.windows.map((window) => [window.id, window.tone, window.remainingPct])).toEqual([
      ["rolling", "warning", 15],
      ["weekly", "danger", 0],
    ]);
    expect(usageReport({ provider: "opencode-go", observedAt: "x", result: { status: "rejected", httpStatus: 403, message: "no" } })).toMatchObject({
      status: "unavailable",
      problem: { kind: "rejected", status: 403 },
    });
  });

  test("summarizes a reading for the provider list", async () => {
    const { quotaSummary } = await import("../shared/quota.js");
    expect(
      quotaSummary({
        provider: "opencode-go",
        observedAt: "x",
        result: { status: "available", windows: [{ id: "rolling", label: "5-hour limit", shortLabel: "5h", usedPct: 12.4, limited: false }] },
      }),
    ).toBe("5h 12%");
  });

  test("registers the quota providers", async () => {
    const { QUOTA_PROVIDERS } = await import("../shared/quota.js");
    expect(QUOTA_PROVIDERS.mistral).toEqual({ label: "Mistral", defaultIntervalMinutes: 10 });
    expect(QUOTA_PROVIDERS["mistral-vibe"]).toEqual({ label: "Mistral Vibe", defaultIntervalMinutes: 10 });
    expect(QUOTA_PROVIDERS["fireworks-nexus"]).toEqual({ label: "Fireworks Nexus", defaultIntervalMinutes: 10 });
    expect(QUOTA_PROVIDERS["vercel-token-pass"]).toEqual({ label: "Vercel Token Pass", defaultIntervalMinutes: 10 });
  });
});

describe("the goal round limit", () => {
  test("reads an empty field as dsh's default and anything else as a whole number of 1 or more", async () => {
    const { parseRoundLimit } = await import("../shared/plugin-settings.js");
    expect(parseRoundLimit("")).toEqual({ ok: true, value: null });
    expect(parseRoundLimit("  ")).toEqual({ ok: true, value: null });
    expect(parseRoundLimit("20")).toEqual({ ok: true, value: 20 });
    expect(parseRoundLimit(" 1000 ")).toEqual({ ok: true, value: 1000 });
    for (const bad of ["0", "-3", "2.5", "1e3", "abc", "99999999999999999999"]) expect(parseRoundLimit(bad)).toEqual({ ok: false });
  });
});

describe("dsh plugin settings", () => {
  test("turns drafts into settings operations, leaving unchanged fields alone", async () => {
    const { fieldOps, parseWhole } = await import("../shared/plugin-settings.js");
    expect(fieldOps({ timeoutMs: 90000 }, { timeoutMs: null, maxOutputBytes: 128000 })).toEqual([
      { op: "unset", path: ["timeoutMs"] },
      { op: "set", path: ["maxOutputBytes"], value: 128000 },
    ]);
    expect(fieldOps({ timeoutMs: 90000 }, { timeoutMs: 90000, maxOutputBytes: null })).toEqual([]);
    expect(parseWhole("0", 0)).toEqual({ ok: true, value: 0 });
    expect(parseWhole("0", 1)).toEqual({ ok: false });
    expect(parseWhole("51", 1, 50)).toEqual({ ok: false });
    expect(parseWhole("", 1, 50)).toEqual({ ok: true, value: null });
  });
});

describe("the Web search and fetch dialog", () => {
  const both = { deepseekModels: true, otherModels: true };
  const neither = { deepseekModels: false, otherModels: false };
  const row = (id: string, enabled: boolean, ready: { deepseekModels: boolean; otherModels: boolean } | undefined, extra: Record<string, unknown> = {}) => ({
    id,
    enabled,
    registered: true,
    title: id,
    ...(ready ? { ready } : {}),
    ...extra,
  });

  test("warns only when no switched-on web provider can serve", async () => {
    const { webWarning } = await import("../shared/plugin-settings.js");
    expect(webWarning("search", [row("exa-keyless", true, both), row("tavily", true, neither)])).toBeUndefined();
    expect(webWarning("search", [row("exa-keyless", false, both), row("tavily", true, neither)])).toMatch(/^Agents get no web_search tool: none of the switched-on/);
    expect(webWarning("fetch", [row("http", false, both)])).toBe("Agents get no web_fetch tool: no web provider for fetch is switched on.");
    expect(webWarning("search", [row("deepseek-official", true, { deepseekModels: true, otherModels: false })])).toMatch(/^Agents on models outside DeepSeek get no web_search tool/);
    // A row whose readiness could not be read counts as usable.
    expect(webWarning("search", [row("other", true, undefined)])).toBeUndefined();
    // A row whose dsh plugin is off does not count.
    expect(webWarning("search", [{ ...row("other", true, both), registered: false }])).toMatch(/no web provider for search is switched on/);
  });

  test("says why a row is skipped", async () => {
    const { webRowStatus } = await import("../shared/plugin-settings.js");
    expect(webRowStatus(row("exa-keyless", true, both))).toBeUndefined();
    expect(webRowStatus(row("tavily", true, neither, { vendor: "tavily", needsKey: true }))).toEqual({ text: "Skipped until its API key is saved below.", tone: "muted" });
    expect(webRowStatus(row("other", true, neither))).toEqual({ text: "Cannot be used now.", tone: "notice" });
    expect(webRowStatus(row("deepseek-search-api", false, neither))).toEqual({ text: "Skipped until a DeepSeek API key is set on the Models tab.", tone: "muted" });
    expect(webRowStatus({ ...row("other", true, both), registered: false })?.text).toMatch(/^Not loaded/);
  });

  test("moves rows, compares orders, and reads time limits in seconds", async () => {
    const { moveRow, parseSeconds, sameWebOrder, secondsOf } = await import("../shared/plugin-settings.js");
    expect(moveRow(["a", "b", "c"], 2, -1)).toEqual(["a", "c", "b"]);
    expect(moveRow(["a", "b", "c"], 0, -1)).toEqual(["a", "b", "c"]);
    expect(sameWebOrder([{ id: "a", enabled: true }], [{ id: "a", enabled: true }])).toBe(true);
    expect(sameWebOrder([{ id: "a", enabled: true }], [{ id: "a", enabled: false }])).toBe(false);
    expect(parseSeconds("15", 1000, 300_000)).toEqual({ ok: true, value: 15_000 });
    expect(parseSeconds("", 1000, 300_000)).toEqual({ ok: true, value: null });
    expect(parseSeconds("301", 1000, 300_000)).toEqual({ ok: false });
    expect(parseSeconds("0", 1000, 300_000)).toEqual({ ok: false });
    expect(secondsOf(60_000)).toBe("60");
    expect(secondsOf(1_500)).toBe("1.5");
  });

  test("shows a saved key masked, and ignores a key from the environment", async () => {
    const { webKeyView } = await import("../shared/plugin-settings.js");
    const key = { id: "tavily", name: "Tavily", ref: "TAVILY_API_KEY", keyUrl: "https://app.tavily.com" };
    const saved = webKeyView({ ...key, credential: { configured: true, writable: true, source: "file", masked: "tvly…abcd" } }, { kind: "untouched" });
    expect(saved.placeholder).toBe("tvly…abcd");
    expect(saved.saved).toEqual({ ref: "TAVILY_API_KEY", masked: "tvly…abcd", writable: true });
    const fromEnv = webKeyView({ ...key, credential: { configured: true, writable: true, source: "env" } }, { kind: "untouched" });
    expect(fromEnv.saved).toBeUndefined();
    expect(fromEnv.hint?.text).toMatch(/^No key: its keyed web providers are skipped/);
    expect(webKeyView({ ...key, credential: { configured: false, writable: true } }, { kind: "untouched" }).hint?.text).toMatch(/^No key: its keyed web providers are skipped/);
    expect(webKeyView({ ...key, credential: { configured: false, writable: true } }, { kind: "typed", text: "has space" }).failure?.text).toMatch(/not in a valid format/);
  });
});

describe("the system prompt dialog", () => {
  test("checks templates as dsh renders them", async () => {
    const { templateIssue } = await import("../shared/plugin-settings.js");
    const variables = ["model", "provider"];
    expect(templateIssue("You run {{model}} from {{provider}}.", variables)).toBeUndefined();
    expect(templateIssue("A lone {{ brace stays text.", variables)).toBeUndefined();
    expect(templateIssue("Hi {{user}}", variables)).toMatch(/not a variable dsh knows/);
    expect(templateIssue("Hi {{ model }}", variables)).toMatch(/not a valid reference/);
    expect(templateIssue("Hi {{mo{del}} there }}", variables)).toMatch(/not a complete/);
  });

  test("sends only what changed, and a field back at its base as a reset", async () => {
    const { systemPromptChanges } = await import("../shared/plugin-settings.js");
    const base = { personaPrefix: "Paseo", personaSuffix: "", includeHarnessIdentity: true, includeRuntimeContext: true };
    const value = { ...base, personaSuffix: "Be brief." };
    expect(systemPromptChanges(value, base, { ...value, includeHarnessIdentity: false })).toEqual({ includeHarnessIdentity: false });
    expect(systemPromptChanges(value, base, { ...value, personaSuffix: "" })).toEqual({ personaSuffix: null });
    expect(systemPromptChanges(value, base, value)).toEqual({});
  });
});

describe("provider proxies", () => {
  test("accepts HTTP and HTTPS proxy URLs with a host", async () => {
    const { proxyUrlFailure } = await import("../shared/provider-rules.js");
    expect(proxyUrlFailure("http://proxy.example:8080")).toBeUndefined();
    expect(proxyUrlFailure(" https://user:p@ss@proxy.example ")).toBeUndefined();
    expect(proxyUrlFailure("socks5://proxy.example:1080")).toMatch(/SOCKS/);
    expect(proxyUrlFailure("proxy.example:8080")).toMatch(/Enter a URL/);
    expect(proxyUrlFailure("http://:8080")).toMatch(/needs a host/);
    expect(proxyUrlFailure("")).toMatch(/Enter a proxy URL/);
  });
});

describe("usage summaries", () => {
  test("leave detail windows, such as one model's limit, out of the short summary", async () => {
    const { quotaSummary } = await import("../shared/quota.js");
    const summary = quotaSummary({
      provider: "explabs",
      observedAt: "2026-12-02T00:00:00Z",
      result: {
        status: "available",
        planLabel: "Pro",
        windows: [
          { id: "today", label: "Today's allowance", shortLabel: "day", usedPct: 50, limited: false },
          { id: "model:x:5h", label: "X: 5-hour tokens", shortLabel: "5h", usedPct: 100, limited: true, summary: false },
        ],
        balances: [{ id: "credits", label: "Credits", remaining: 82.5, unit: "usd" }],
      },
    });
    expect(summary).toBe("day 50% · $82.50 left");
  });
});
