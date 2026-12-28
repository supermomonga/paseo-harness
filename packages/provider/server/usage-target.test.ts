import { describe, expect, test } from "bun:test";
import type { UsageScope } from "@getpaseo/plugin/server/usage";
import { UsageTargets, usageScopeMatchesProvider, usageTargetOfScope } from "./usage-target.js";

const session = (model: string | undefined, agentId = "agent-1"): UsageScope => ({
  kind: "session",
  provider: "paseo-harness",
  ...(model === undefined ? {} : { model }),
  env: { PASEO_AGENT_ID: agentId },
});

describe("usage target of a session scope", () => {
  test("host-wide scopes and configured-provider scopes allow every provider", () => {
    expect(usageTargetOfScope({ kind: "global" })).toBeUndefined();
    expect(usageTargetOfScope(session(undefined))).toBeUndefined();
    expect(usageScopeMatchesProvider({ kind: "global" }, "commandcode")).toBe(true);
  });

  test("a direct model's provider comes from its route ID", () => {
    expect(usageTargetOfScope(session("commandcode/deepseek-v4.1-flash"))).toBe("commandcode");
    expect(usageScopeMatchesProvider(session("commandcode/deepseek-v4.1-flash"), "commandcode")).toBe(true);
    expect(usageScopeMatchesProvider(session("commandcode/deepseek-v4.1-flash"), "opencode-go")).toBe(false);
  });

  test("another Paseo provider's session never matches, even when its model has no route prefix", () => {
    const builtinVibe: UsageScope = {
      kind: "session",
      provider: "mistral-vibe",
      model: "devstral-small",
      env: {},
    };
    expect(usageTargetOfScope(builtinVibe)).toBeNull();
    expect(usageScopeMatchesProvider(builtinVibe, "mistral-vibe")).toBe(false);
    expect(usageScopeMatchesProvider(builtinVibe, "commandcode")).toBe(false);
    expect(
      usageScopeMatchesProvider({ ...builtinVibe, model: "mistral-vibe/mistral-large" }, "mistral-vibe"),
    ).toBe(false);
  });

  test("a Router model uses the provider the session reported as its active Route", () => {
    const targets = new UsageTargets();
    expect(usageScopeMatchesProvider(session("router/flash"), "commandcode", targets)).toBe(false);
    targets.set("agent-1", "session-1", "commandcode");
    expect(usageTargetOfScope(session("router/flash"), targets)).toBe("commandcode");
    expect(usageScopeMatchesProvider(session("router/flash"), "commandcode", targets)).toBe(true);
    expect(usageScopeMatchesProvider(session("router/flash"), "opencode-go", targets)).toBe(false);

    // The model picker switched providers: the next lookup follows the new target.
    targets.set("agent-1", "session-1", "opencode-go");
    expect(usageScopeMatchesProvider(session("router/flash"), "commandcode", targets)).toBe(false);
    expect(usageScopeMatchesProvider(session("router/flash"), "opencode-go", targets)).toBe(true);

    // A Router with no active Route reports null and has no usage source.
    targets.set("agent-1", "session-1", null);
    expect(usageScopeMatchesProvider(session("router/flash"), "commandcode", targets)).toBe(false);
  });

  test("closing an old session does not forget a newer session's target", () => {
    const targets = new UsageTargets();
    targets.set("agent-1", "session-1", "commandcode");
    targets.set("agent-1", "session-2", "opencode-go");
    targets.forget("agent-1", "session-1");
    expect(targets.get("agent-1")).toBe("opencode-go");
    targets.forget("agent-1", "session-2");
    expect(targets.get("agent-1")).toBeUndefined();
  });
});
