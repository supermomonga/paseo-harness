import { describe, expect, test } from "bun:test";
import { subagentGuidance } from "./prompts.js";

const context = {
  capabilities: [],
  agentId: "agent-1",
  depth: 0,
  limits: { maxDepth: 1, maxActiveChildren: 8 },
};

describe("subagentGuidance", () => {
  test("explains Paseo 0.22 agent subscriptions for Paseo's own agent tools", () => {
    const guidance = subagentGuidance(context, undefined);
    expect(guidance).toContain("`create_agent` subscribes to an attached child by default");
    expect(guidance).toContain("completion arrives as a Paseo notification message");
    expect(guidance).toContain("`send_agent_prompt` keeps that subscription");
    expect(guidance).toContain("`subscribe_agent`");
    expect(guidance).not.toContain("notifyOnFinish");
  });
});
