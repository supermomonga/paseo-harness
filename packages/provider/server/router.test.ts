import { describe, expect, test } from "bun:test";
import { routeCheck } from "../shared/models-logic.js";
import {
  effortFor,
  failureBlock,
  failureKind,
  hiddenRoutes,
  mergeBlocks,
  QUOTA_COOLDOWN_MS,
  readingBlock,
  routeAvailability,
  routerIdProblem,
  routersProblem,
  suggestRouterId,
  TRANSIENT_COOLDOWN_MS,
  waitText,
  type RouteBlock,
  type RouterConfig,
  type UsageReading,
} from "../shared/router-rules.js";
import { duplicateRouter, firstReady, routeStateOf, routeUsageText, upsertRouter } from "../shared/router-view.js";
import type { HostMessage, QuotaReading } from "./protocol.js";
import { QuotaStore } from "./quota.js";
import { agentsUsingRouters, RouterHub, routerIdOf } from "./router.js";

const NOW = Date.parse("2026-12-16T03:00:00Z");
const go = { provider: "opencode-go", model: "deepseek-v4.1-flash" };
const goat = { provider: "commandcode", model: "deepseek-v4.1-flash" };
const route = (base: { provider: string; model: string }, patch: Partial<RouterConfig["routes"][number]> = {}) => ({ ...base, enabled: true, effort: "default", ...patch });
const router = (patch: Partial<RouterConfig> = {}): RouterConfig => ({ id: "flash", name: "Flash Router", returnTo: "request", routes: [route(go), route(goat)], ...patch });

function reading(provider: string, windows: Array<{ id: string; limited: boolean; resetsAt?: string; usedPct?: number }>, balances?: number[]): UsageReading {
  return {
    provider,
    observedAt: new Date(NOW - 60_000).toISOString(),
    result: {
      status: "available",
      windows: windows.map((window) => ({ label: window.id, shortLabel: window.id, usedPct: window.usedPct ?? (window.limited ? 100 : 10), ...window })),
      ...(balances ? { balances: balances.map((remaining) => ({ label: "Credits", remaining, unit: "usd" })) } : {}),
    },
  };
}

describe("Router IDs and saved Routers", () => {
  test("an ID is lowercase letters, digits, dots, underscores, or dashes, and unique", () => {
    expect(routerIdProblem("flash", [])).toBeUndefined();
    expect(routerIdProblem("v4.1_flash-2", [])).toBeUndefined();
    expect(routerIdProblem("", [])).toBe("Enter an ID.");
    expect(routerIdProblem("Flash", [])).toBeDefined();
    expect(routerIdProblem("-flash", [])).toBeDefined();
    expect(routerIdProblem("a/b", [])).toBeDefined();
    expect(routerIdProblem("flash", ["flash"])).toBe("Another Router uses this ID.");
  });

  test("an ID is suggested from the name", () => {
    expect(suggestRouterId("DeepSeek V4.1 Flash Router")).toBe("deepseek-v4.1-flash-router");
    expect(suggestRouterId("  — Fast!  ")).toBe("fast");
  });

  test("a set of Routers is refused for duplicate IDs or Routes, nesting, or empty names", () => {
    expect(routersProblem([router()])).toBeUndefined();
    expect(routersProblem([router(), router()])).toContain("Another Router uses this ID.");
    expect(routersProblem([router({ name: " " })])).toContain("Enter a name.");
    expect(routersProblem([router({ routes: [route(go), route(go)] })])).toContain("twice");
    expect(routersProblem([router({ routes: [route({ provider: "router", model: "other" })] })])).toContain("malformed");
  });

  test("custom APIs cannot take the route Model Routers use", () => {
    expect(routeCheck("router", []).error).toBe("Model Routers use this ID; choose another.");
  });

  test("Routers that hide their Routes keep every one of them, on or off, out of the model picker (ADR 36)", () => {
    const glm = { provider: "opencode-go", model: "glm-5.3-flash" };
    const hiding = router({ hideRoutes: true, routes: [route(go), route(goat, { enabled: false })] });
    const other = router({ id: "other", hideRoutes: true, routes: [route(goat), route(glm)] });
    const shown = router({ id: "shown", routes: [route(glm)] });
    expect(hiddenRoutes([shown])).toEqual(new Map());
    expect(hiddenRoutes([shown, hiding, other])).toEqual(
      new Map([
        ["opencode-go/deepseek-v4.1-flash", "flash"],
        ["commandcode/deepseek-v4.1-flash", "flash"],
        ["opencode-go/glm-5.3-flash", "other"],
      ]),
    );
  });

  test("duplicating a Router keeps whether it hides its Routes", () => {
    expect(duplicateRouter(router({ hideRoutes: true }), ["flash"]).hideRoutes).toBe(true);
  });
});

describe("failures", () => {
  test("quota and credit move on at once; temporary failures after retries; authentication never", () => {
    expect(failureKind("QUOTA")).toBe("quota");
    expect(failureKind("ACCOUNT_QUOTA")).toBe("quota");
    expect(failureKind("RATE_LIMIT")).toBe("transient");
    expect(failureKind("HTTP_503")).toBe("transient");
    expect(failureKind("MISSING_CREDENTIAL")).toBe("unusable");
    expect(failureKind("CONTEXT_WINDOW_EXCEEDED")).toBe("unfit");
    expect(failureKind("ABORTED")).toBe("abort");
    expect(failureKind("AUTH")).toBe("fail");
  });

  test("a used-up quota rests the provider for 10 minutes unless a time is known", () => {
    const block = failureBlock(go, { code: "QUOTA", message: "quota exceeded" }, "quota", NOW);
    expect(block).toMatchObject({ scope: "provider", provider: "opencode-go", until: NOW + QUOTA_COOLDOWN_MS, reason: "quota or credit used up" });
    expect(block.model).toBeUndefined();
    expect(failureBlock(go, { code: "QUOTA", message: "" }, "quota", NOW, { readingUntil: NOW + 3_600_000 }).until).toBe(NOW + 3_600_000);
  });

  test("a temporary failure rests the Route for a minute, or until Retry-After", () => {
    const block = failureBlock(go, { code: "RATE_LIMIT", message: "" }, "transient", NOW, { retries: 5 });
    expect(block).toMatchObject({ scope: "route", model: go.model, until: NOW + TRANSIENT_COOLDOWN_MS, reason: "rate limit after 5 retries" });
    expect(failureBlock(go, { code: "SERVER", message: "", providerRetryAfterMs: 120_000 }, "transient", NOW).until).toBe(NOW + 120_000);
  });

  test("merging keeps the later end and drops ended blocks", () => {
    const early: RouteBlock = { scope: "provider", provider: "opencode-go", until: NOW + 1_000, reason: "a", at: NOW };
    const late: RouteBlock = { ...early, until: NOW + 5_000, reason: "b" };
    const ended: RouteBlock = { ...early, provider: "commandcode", until: NOW - 1 };
    expect(mergeBlocks([early, ended], [late], NOW)).toEqual([late]);
    expect(mergeBlocks([late], [early], NOW)).toEqual([late]);
  });
});

describe("availability", () => {
  test("a provider's block covers its every model; a Route's block covers only its model", () => {
    const shared = { blocks: [{ scope: "provider" as const, provider: "opencode-go", until: NOW + 60_000, reason: "quota or credit used up", at: NOW }], readings: [] };
    expect(routeAvailability(go, shared, NOW)).toEqual({ ready: false, until: NOW + 60_000, reason: "quota or credit used up" });
    expect(routeAvailability(goat, shared, NOW).ready).toBe(true);
    const routeOnly = { blocks: [{ scope: "route" as const, provider: "opencode-go", model: "other", until: NOW + 60_000, reason: "server", at: NOW }], readings: [] };
    expect(routeAvailability(go, routeOnly, NOW).ready).toBe(true);
  });

  test("a usage reading at its limit rests the Route until the reset; a passed reset counts as recovered", () => {
    const reset = new Date(NOW + 2 * 3_600_000).toISOString();
    const limited = reading("opencode-go", [
      { id: "rolling", limited: true, resetsAt: reset },
      { id: "weekly", limited: false },
    ]);
    expect(readingBlock(limited, go.model, NOW)).toEqual({ until: NOW + 2 * 3_600_000, reason: "rolling reached" });
    expect(routeAvailability(go, { blocks: [], readings: [limited] }, NOW).ready).toBe(false);
    const passed = reading("opencode-go", [{ id: "rolling", limited: true, resetsAt: new Date(NOW - 1).toISOString() }]);
    expect(readingBlock(passed, go.model, NOW)).toBeUndefined();
  });

  test("a model's own limit applies to that model only, and the free allowance never blocks", () => {
    const own = reading("explabs", [
      { id: "model:claude-opus:daily", limited: true },
      { id: "free-today", limited: true },
    ]);
    expect(readingBlock(own, "claude-opus", NOW)?.until).toBe(NOW - 60_000 + QUOTA_COOLDOWN_MS);
    expect(readingBlock(own, "deepseek-v4.1-flash", NOW)).toBeUndefined();
  });

  test("an Experiential Labs account without plan limits stops when its credit runs out", () => {
    expect(readingBlock(reading("explabs", [], [0]), "any", NOW)?.reason).toBe("no credit left");
    expect(readingBlock(reading("explabs", [], [3.5]), "any", NOW)).toBeUndefined();
    expect(readingBlock(reading("explabs", [{ id: "today", limited: false }], [0]), "any", NOW)).toBeUndefined();
  });

  test("Experiential Labs' reference billing cycle never blocks", () => {
    const reference = reading("explabs", [{ id: "cycle", limited: true, resetsAt: new Date(NOW + 86_400_000).toISOString() }], [3.5]);
    expect(readingBlock(reference, "any", NOW)).toBeUndefined();
  });
});

describe("reasoning levels", () => {
  const efforts = ["low", "medium", "high"];
  test("the agent's level when the Route takes it, else the Router's for the Route, else the model's default", () => {
    expect(effortFor({ effort: "low" }, "high", efforts)).toBe("high");
    expect(effortFor({ effort: "low" }, "max", efforts)).toBe("low");
    expect(effortFor({ effort: "low" }, undefined, efforts)).toBe("low");
    expect(effortFor({ effort: "low" }, "default", efforts)).toBe("low");
    expect(effortFor({ effort: "default" }, "max", efforts)).toBeUndefined();
    expect(effortFor({ effort: "xhigh" }, undefined, efforts)).toBeUndefined();
  });
});

describe("the Model Router tab's words", () => {
  test("waits read as hours and minutes", () => {
    expect(waitText(20_000)).toBe("under a minute");
    expect(waitText(5 * 60_000)).toBe("5m");
    expect(waitText(133 * 60_000)).toBe("2h 13m");
    expect(waitText(3 * 24 * 3_600_000)).toBe("3d");
  });

  test("a Route's usage lists its plan's windows, its own model's, and credit", () => {
    const usage = reading("explabs", [
      { id: "today", limited: false, usedPct: 41.6 },
      { id: "model:claude-opus:daily", limited: false, usedPct: 12 },
      { id: "model:other:daily", limited: false, usedPct: 99 },
      { id: "free-today", limited: false, usedPct: 50 },
    ], [4.2]);
    expect(routeUsageText({ provider: "explabs", model: "claude-opus" }, [usage])).toBe("today 42% · model:claude-opus:daily 12% · Credits $4.20");
    expect(routeUsageText(go, [usage])).toBeUndefined();
  });

  test("a Route's state: off, missing, ready, or resting with its reason", () => {
    const shared = { blocks: [{ scope: "provider" as const, provider: "opencode-go", until: NOW + 30 * 60_000, reason: "quota or credit used up", at: NOW }], readings: [] };
    expect(routeStateOf(route(go, { enabled: false }), true, shared, NOW).text).toBe("Off");
    expect(routeStateOf(route(go), false, shared, NOW).tone).toBe("error");
    expect(routeStateOf(route(goat), true, shared, NOW)).toEqual({ tone: "success", text: "Ready" });
    expect(routeStateOf(route(go), true, shared, NOW).text).toBe("Resting: quota or credit used up, back in 30m");
    const known = new Set(["opencode-go/deepseek-v4.1-flash", "commandcode/deepseek-v4.1-flash"]);
    expect(firstReady(router(), known, shared, NOW)?.provider).toBe("commandcode");
  });

  test("duplicating takes a free ID, and saving replaces by ID", () => {
    const copy = duplicateRouter(router(), ["flash", "flash-copy"]);
    expect(copy).toMatchObject({ id: "flash-copy-2", name: "Flash Router (copy)" });
    expect(copy.routes).not.toBe(router().routes);
    expect(upsertRouter([router()], { ...router(), name: "Renamed" }).map((entry) => entry.name)).toEqual(["Renamed"]);
    expect(upsertRouter([router()], copy).map((entry) => entry.id)).toEqual(["flash", "flash-copy-2"]);
  });
});

describe("RouterHub", () => {
  const quotaReading = (provider: string, at: number): QuotaReading => ({ provider, observedAt: new Date(at).toISOString(), result: { status: "not-configured" } });

  test("shares a session's blocks and every usage reading with all sessions, and the saved Routers", async () => {
    const quotas = new QuotaStore();
    const hub = new RouterHub(quotas);
    const first: HostMessage[] = [];
    const second: HostMessage[] = [];
    hub.attach({ send: (message) => first.push(message), model: () => "router/flash" });
    const detach = hub.attach({ send: (message) => second.push(message), model: () => "opencode-go/deepseek-v4.1-flash" });
    expect(first).toEqual([{ type: "router.state", state: { blocks: [], readings: [] } }]);

    const block: RouteBlock = { scope: "provider", provider: "opencode-go", until: Date.now() + 60_000, reason: "quota or credit used up", at: Date.now() };
    hub.block(block);
    quotas.update(quotaReading("commandcode", Date.now()));
    await new Promise((resolve) => setTimeout(resolve, 150));
    const last = first.at(-1) as Extract<HostMessage, { type: "router.state" }>;
    expect(last.state.blocks).toEqual([block]);
    expect(last.state.readings.map((entry) => entry.provider)).toEqual(["commandcode"]);
    expect(second.at(-1)).toEqual(last);

    hub.config([router()]);
    expect(first.at(-1)).toEqual({ type: "router.config", routers: [router()] });
    expect(Object.fromEntries(hub.running())).toEqual({ flash: 1 });
    detach();
    hub.config([]);
    expect(second.at(-1)?.type).toBe("router.config");
    expect((second.at(-1) as Extract<HostMessage, { type: "router.config" }>).routers).toEqual([router()]);
    hub.dispose();
  });

  test("counts the Paseo agents whose model is each Router, across pages", async () => {
    const pages = [
      { entries: [{ agent: { provider: "paseo-harness", model: "router/flash" } }, { agent: { provider: "paseo-harness/router/flash", model: null } }], pageInfo: { hasMore: true, nextCursor: "c1", prevCursor: null } },
      { entries: [{ agent: { provider: "paseo-harness", model: "opencode-go/x" } }, { agent: { provider: "claude", model: "router/flash" } }, { agent: { provider: "paseo-harness", model: "router/pro" } }], pageInfo: { hasMore: false, nextCursor: null, prevCursor: null } },
    ];
    const cursors: Array<string | undefined> = [];
    const api = {
      agents: {
        list: async (options: { page?: { cursor?: string } }) => {
          cursors.push(options.page?.cursor);
          return pages[cursors.length - 1];
        },
      },
    };
    const hub = new RouterHub(new QuotaStore());
    expect(await agentsUsingRouters(api as never, hub)).toEqual({ flash: 2, pro: 1 });
    expect(cursors).toEqual([undefined, "c1"]);
    expect(routerIdOf("router/flash")).toBe("flash");
    expect(routerIdOf("router/")).toBeUndefined();
    expect(routerIdOf("opencode-go/flash")).toBeUndefined();
    hub.dispose();
  });
});
