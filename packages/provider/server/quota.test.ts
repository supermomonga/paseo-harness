import { describe, expect, test } from "bun:test";
import type { UsageSourceRegistration } from "@getpaseo/plugin/server/usage";
import { QuotaStore, registerQuota } from "./quota.js";
import { UsageTargets } from "./usage-target.js";

function reading(provider: string) {
  return {
    provider,
    observedAt: "2026-12-20T00:00:00.000Z",
    result: {
      status: "available" as const,
      windows: [{ id: "weekly", label: "Weekly", shortLabel: "wk", usedPct: 40, limited: false }],
    },
  };
}

function setup() {
  const sources: UsageSourceRegistration[] = [];
  const server = {
    registerSettings: () => ({ read: async () => ({ status: "ready", values: { intervals: {} } }), subscribe: () => () => {} }),
    handle: () => {},
    registerUsageSource: (source: UsageSourceRegistration) => sources.push(source),
  };
  const store = new QuotaStore();
  store.update(reading("commandcode"));
  store.update(reading("opencode-go"));
  const targets = new UsageTargets();
  const stop = registerQuota(server as never, store, {}, () => {}, targets);
  return { sources, store, targets, stop };
}

describe("quota usage sources", () => {
  test("host-wide lookups list every configured provider", async () => {
    const { sources, stop } = setup();
    try {
      const commandcode = sources.find((source) => source.id === "quota-commandcode")!;
      const opencode = sources.find((source) => source.id === "quota-opencode-go")!;
      expect((await commandcode.discover({ kind: "global" })).map((account) => account.key)).toEqual(["commandcode"]);
      expect((await opencode.discover({ kind: "global" })).map((account) => account.key)).toEqual(["opencode-go"]);
      // A configured provider's host-wide discovery has no model and keeps its accounts discoverable.
      expect((await commandcode.discover({ kind: "session", provider: "paseo-harness", env: {} })).map((account) => account.key)).toEqual(["commandcode"]);
    } finally {
      stop();
    }
  });

  test("a session lists only the quota source of its model provider, and follows model changes", async () => {
    const { sources, targets, stop } = setup();
    try {
      const commandcode = sources.find((source) => source.id === "quota-commandcode")!;
      const opencode = sources.find((source) => source.id === "quota-opencode-go")!;
      const direct = (model: string) => ({ kind: "session" as const, provider: "paseo-harness", model, env: { PASEO_AGENT_ID: "agent-1" } });

      expect((await commandcode.discover(direct("commandcode/deepseek"))).map((account) => account.key)).toEqual(["commandcode"]);
      expect(await commandcode.discover(direct("opencode-go/deepseek"))).toEqual([]);
      expect((await opencode.discover(direct("opencode-go/deepseek"))).map((account) => account.key)).toEqual(["opencode-go"]);

      const router = direct("router/flash");
      expect(await commandcode.discover(router)).toEqual([]);
      targets.set("agent-1", "session-1", "commandcode");
      expect((await commandcode.discover(router)).map((account) => account.key)).toEqual(["commandcode"]);
      expect(await opencode.discover(router)).toEqual([]);

      // The user picked a model on another provider: the next lookup answers for that provider.
      targets.set("agent-1", "session-1", "opencode-go");
      expect(await commandcode.discover(router)).toEqual([]);
      expect((await opencode.discover(router)).map((account) => account.key)).toEqual(["opencode-go"]);
    } finally {
      stop();
    }
  });
});
