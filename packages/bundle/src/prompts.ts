import type { HarnessSessionContext } from "../../provider/server/protocol.js";

/** Placed after dsh's own sections so dsh's prompt stays unchanged in front (decision: append). */
export const PASEO_SECTION_ORDER = 10_000;

export function subagentGuidance(context: HarnessSessionContext, childName: string | undefined): string {
  const canCreate = context.agentId !== undefined && context.depth < context.limits.maxDepth;
  const lines = [
    "# Agents in Paseo",
    "",
    "You run as a Paseo agent. Paseo shows the user every agent you create.",
    "",
  ];
  if (canCreate)
    lines.push(
      "- Use `subagent` to delegate work to another paseo-harness agent. It returns the child's name immediately and the child works in the background. Its completion notice reaches you as a new message, so end your turn instead of polling. Use `send_message` to give a running or finished child more work, `interrupt_agent` to stop its current work, `list_agents` to see your children, and `wait_agent` only when you have nothing else to do.",
      "- Use Paseo's own agent tools (such as `mcp__paseo__create_agent`) only when the work needs a different provider, such as Claude Code or Codex. `create_agent` subscribes to an attached child by default, so its completion arrives as a Paseo notification message; `send_agent_prompt` keeps that subscription, and a `detached` or top-level child needs `subscribe_agent`.",
      `- At most ${context.limits.maxActiveChildren} of your \`subagent\` children run at the same time.`,
    );
  else
    lines.push(
      "- You cannot create paseo-harness subagents from this agent: it is already at the subagent depth limit, or Paseo did not identify it.",
    );
  if (childName !== undefined)
    lines.push(
      "",
      `You are a subagent named "${childName}". Your final message is delivered to the agent that created you, "lead", when your turn ends. Use \`send_message\` with agent "lead" only for something it needs to know before you finish.`,
    );
  return lines.join("\n");
}

export function paseoSystemPrompt(systemPrompt: string): string {
  return ["# Instructions from Paseo", "", systemPrompt.trim()].join("\n");
}
