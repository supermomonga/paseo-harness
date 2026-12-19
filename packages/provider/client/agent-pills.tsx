import type { PluginComposerPillItemProps } from "@getpaseo/plugin/client";
import { useWorkspaceLayout } from "@getpaseo/plugin/client";
import { ComposerPill } from "@getpaseo/plugin/client/ui";
import { useAgentUiState } from "./agent-state";
import { goalIcon, goalPhaseLabel, goalPillLabel } from "./goal-view";
import { jobRunning } from "./jobs";
import { RouterPopover, routerShown } from "./router-pill";

/**
 * The Goal pill: shows a paseo-harness agent's goal and opens its panel (ADR 15). Declarative
 * composer pill items mount once per visible agent tab, so a pill needs no per-agent registration
 * or workspace tracking of its own.
 */
export function GoalPill({ agentId, workspaceId }: PluginComposerPillItemProps) {
  const state = useAgentUiState(agentId);
  const layout = useWorkspaceLayout(workspaceId);
  const goal = state?.goal;
  if (!goal) return null;
  return (
    <ComposerPill
      icon={goalIcon(goal)}
      label={goalPillLabel(goal)}
      title={goalPhaseLabel(goal)}
      onPress={() => {
        layout.open({ panelId: "goal", params: { agentId } }, { placement: { type: "explorer" } });
      }}
    />
  );
}

/** The Background jobs pill: appears while a paseo-harness agent runs background jobs. */
export function JobsPill({ agentId, workspaceId }: PluginComposerPillItemProps) {
  const state = useAgentUiState(agentId);
  const layout = useWorkspaceLayout(workspaceId);
  const running = state?.jobs.filter(jobRunning).length ?? 0;
  if (running === 0) return null;
  return (
    <ComposerPill
      icon="SquareTerminal"
      label={running === 1 ? "1 job" : `${running} jobs`}
      title="Background jobs"
      onPress={() => {
        layout.open({ panelId: "jobs", params: { agentId } }, { placement: { type: "explorer" } });
      }}
    />
  );
}

/** The Model Router pill: the Route serving the agent now, or that it waits for one (ADR 35). */
export function RouterPill({ agentId, openPopover }: PluginComposerPillItemProps) {
  const state = useAgentUiState(agentId);
  if (!state?.live || !state.router) return null;
  const shown = routerShown(state.router);
  return <ComposerPill icon={shown.icon} label={shown.label} title={shown.title} onPress={() => openPopover(RouterPopover)} />;
}
