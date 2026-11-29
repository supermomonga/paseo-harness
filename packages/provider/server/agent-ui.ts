import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  agentStatesSubscription,
  goalActionRpc,
  jobKillRpc,
  jobOutputRpc,
  trajectoryDetailRpc,
  trajectoryListRpc,
} from "../shared/agent-ui.js";
import type { AgentStateStore } from "./agent-state.js";
import type { SessionDirectory } from "./connection.js";

/**
 * Serves the plugin's goal, jobs, and trajectory UI. Each request goes to the agent's running
 * paseo-harness session; the state subscription is fed by what the sessions report.
 */
export function registerAgentUi(server: PluginServerContext, directory: SessionDirectory, states: AgentStateStore): void {
  server.handle(agentStatesSubscription, (_input, { push, signal }) => {
    void push({ agents: states.all() });
    const release = states.subscribe((agents) => void push({ agents }));
    signal.addEventListener("abort", release, { once: true });
  });
  server.handle(goalActionRpc, ({ agentId, ...params }) => directory.live(agentId).query("goal.action", params));
  server.handle(jobOutputRpc, ({ agentId, ...params }) => directory.live(agentId).query("jobs.output", params));
  server.handle(jobKillRpc, ({ agentId, ...params }) => directory.live(agentId).query("jobs.kill", params));
  server.handle(trajectoryListRpc, ({ agentId }) => directory.live(agentId).query("trajectory.list", {}));
  server.handle(trajectoryDetailRpc, ({ agentId, seq }) => directory.live(agentId).query("trajectory.detail", { seq }));
}
