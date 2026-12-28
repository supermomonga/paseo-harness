import { describe, expect, test } from "bun:test";
import type { UsageScope, UsageSourceRegistration } from "@getpaseo/plugin/server/usage";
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
  store.update(reading("mistral"));
  store.update(reading("mistral-vibe"));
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

  test("keeps Paseo's built-in Mistral Vibe separate from the dsh Mistral routes", async () => {
    const { sources, stop } = setup();
    try {
      const mistral = sources.find((source) => source.id === "quota-mistral")!;
      const vibe = sources.find((source) => source.id === "quota-mistral-vibe")!;
      expect(mistral).toMatchObject({ label: "Mistral", providers: ["paseo-harness"] });
      expect(vibe).toMatchObject({ label: "Mistral Vibe", providers: ["paseo-harness"] });

      const scope = (provider: string, model: string): UsageScope => ({
        kind: "session",
        provider,
        model,
        env: { PASEO_AGENT_ID: "agent-1" },
      });
      const accountKeys = (accounts: Awaited<ReturnType<UsageSourceRegistration["discover"]>>) =>
        accounts.map((account) => ({ key: account.key, provider: account.provider }));

      expect(accountKeys(await vibe.discover(scope("paseo-harness", "mistral-vibe/mistral-large")))).toEqual([
        { key: "mistral-vibe", provider: "paseo-harness" },
      ]);
      expect(await mistral.discover(scope("paseo-harness", "mistral-vibe/mistral-large"))).toEqual([]);
      expect(accountKeys(await mistral.discover(scope("paseo-harness", "mistral/mistral-large")))).toEqual([
        { key: "mistral", provider: "paseo-harness" },
      ]);
      expect(await vibe.discover(scope("paseo-harness", "mistral/mistral-large"))).toEqual([]);

      // Paseo's built-in Mistral Vibe provider uses provider ID "mistral-vibe"; neither source answers for it.
      const builtin = scope("mistral-vibe", "devstral-small");
      expect(await vibe.discover(builtin)).toEqual([]);
      expect(await mistral.discover(builtin)).toEqual([]);
      expect(accountKeys(await mistral.discover({ kind: "global" }))).toEqual([{ key: "mistral", provider: "paseo-harness" }]);
      expect(accountKeys(await vibe.discover({ kind: "global" }))).toEqual([{ key: "mistral-vibe", provider: "paseo-harness" }]);
    } finally {
      stop();
    }
  });
});
