import { useSubscription } from "@getpaseo/plugin/client";
import { useCallback, useState } from "react";
import { agentStatesSubscription, type AgentUiState } from "../shared/agent-ui";

/**
 * One agent's UI state from the plugin's `agents.state` subscription: `undefined` before the
 * first event, and null when no state is reported for that agent.
 */
export function useAgentUiState(agentId: string): AgentUiState | null | undefined {
  const [agents, setAgents] = useState<AgentUiState[] | undefined>(undefined);
  const receive = useCallback(({ agents }: { agents: AgentUiState[] }) => setAgents(agents), []);
  useSubscription(agentStatesSubscription, {}, receive);
  if (agents === undefined) return undefined;
  return agents.find((candidate) => candidate.agentId === agentId) ?? null;
}
