import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  agentStatesSubscription,
  goalActionRpc,
  jobKillRpc,
  jobOutputRpc,
  trajectoryDetailRpc,
  trajectoryListRpc,
  type AgentUiState,
} from "../shared/agent-ui.js";
import type { AgentStateStore } from "./agent-state.js";
import type { SessionDirectory } from "./connection.js";
import { refreshAgentSnapshot } from "./paseo-api.js";

/**
 * Serves the plugin's goal, jobs, and trajectory UI. Each request goes to the agent's running
 * paseo-harness session; the state subscription is fed by what the sessions report.
 */
export function registerAgentUi(server: PluginServerContext, directory: SessionDirectory, states: AgentStateStore): void {
  server.handle(agentStatesSubscription, async ({ agentId }, context) => {
    await refreshAgentSnapshot(context, agentId);
    if (context.signal.aborted) return;
    const send = (state: AgentUiState | null) => {
      void context.push({ state });
    };
    send(states.get(agentId));
    const release = states.subscribeAgent(agentId, send);
    context.signal.addEventListener("abort", release, { once: true });
    return release;
  });
  server.handle(goalActionRpc, async ({ agentId, ...params }, context) => {
    await refreshAgentSnapshot(context, agentId);
    return directory.live(agentId).query("goal.action", params);
  });
  server.handle(jobOutputRpc, async ({ agentId, ...params }, context) => {
    await refreshAgentSnapshot(context, agentId);
    return directory.live(agentId).query("jobs.output", params);
  });
  server.handle(jobKillRpc, async ({ agentId, ...params }, context) => {
    await refreshAgentSnapshot(context, agentId);
    return directory.live(agentId).query("jobs.kill", params);
  });
  server.handle(trajectoryListRpc, async ({ agentId }, context) => {
    await refreshAgentSnapshot(context, agentId);
    return directory.live(agentId).query("trajectory.list", {});
  });
  server.handle(trajectoryDetailRpc, async ({ agentId, seq }, context) => {
    await refreshAgentSnapshot(context, agentId);
    return directory.live(agentId).query("trajectory.detail", { seq });
  });
}
