import type { PluginTab } from "@getpaseo/plugin/client";
import { useAgent, useWorkspace } from "@getpaseo/plugin/client";
import { useEffect } from "react";

/** An agent panel's tab title: the panel's name and, when known, the agent's or project's name. */
export function agentPanelTabTitle(panel: string, agentTitle: string | null | undefined, projectName: string | null | undefined): string {
  const name = agentTitle?.trim() || projectName?.trim();
  return name ? `${panel} · ${name}` : panel;
}

/** Keeps an agent panel's tab title in step with the agent's and workspace's names while mounted. */
export function useAgentPanelTitle(tab: PluginTab, panel: string, agentId: string, workspaceId: string): void {
  const agentTitle = useAgent(agentId, (agent) => agent.title);
  const projectName = useWorkspace(workspaceId, (workspace) => workspace.projectDisplayName ?? workspace.name);
  const { setTitle } = tab;
  useEffect(() => {
    setTitle(agentPanelTabTitle(panel, agentTitle, projectName));
    return () => setTitle(null);
  }, [setTitle, panel, agentTitle, projectName]);
}
