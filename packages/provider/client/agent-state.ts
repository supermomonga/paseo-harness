import { useSubscription } from "@getpaseo/plugin/client";
import { useCallback, useState } from "react";
import { agentStatesSubscription, type AgentUiState } from "../shared/agent-ui";

/**
 * One agent's UI state from the plugin's `agents.state` subscription: `undefined` before the
 * first event for that agent, and null when no state is reported for it.
 */
export function useAgentUiState(agentId: string): AgentUiState | null | undefined {
  const [snapshot, setSnapshot] = useState<{ agentId: string; state: AgentUiState | null } | undefined>(undefined);
  const receive = useCallback(({ state }: { state: AgentUiState | null }) => setSnapshot({ agentId, state }), [agentId]);
  useSubscription(agentStatesSubscription, { agentId }, receive);
  return snapshot?.agentId === agentId ? snapshot.state : undefined;
}
