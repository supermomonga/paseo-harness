import type { PluginTheme } from "@getpaseo/plugin";
import type { GoalStateView } from "../shared/agent-ui";

export function goalPhaseLabel(goal: GoalStateView): string {
  switch (goal.phase) {
    case "active":
      return goal.activation === "armed" ? "Working on the goal" : "Goal waiting to resume";
    case "paused":
      return "Goal paused";
    case "blocked":
      return "Goal blocked";
    case "complete":
      return "Goal complete";
  }
}

export function goalPillLabel(goal: GoalStateView): string {
  switch (goal.phase) {
    case "active":
      return goal.activation === "armed" ? `Goal ${goal.roundsStarted}/${goal.maxGoalRounds}` : "Goal waiting";
    case "paused":
      return "Goal paused";
    case "blocked":
      return "Goal blocked";
    case "complete":
      return "Goal done";
  }
}

export function goalIcon(goal: GoalStateView): string {
  switch (goal.phase) {
    case "active":
      return goal.activation === "armed" ? "Goal" : "CirclePause";
    case "paused":
      return "CirclePause";
    case "blocked":
      return "CircleAlert";
    case "complete":
      return "CircleCheckBig";
  }
}

export function phaseColor(goal: GoalStateView, theme: PluginTheme): string {
  switch (goal.phase) {
    case "complete":
      return theme.colors.statusSuccess;
    case "blocked":
      return theme.colors.statusDanger;
    case "paused":
      return theme.colors.statusWarning;
    case "active":
      return goal.activation === "armed" ? theme.colors.foreground : theme.colors.statusWarning;
  }
}

export const goalResumable = (goal: GoalStateView): boolean =>
  goal.phase === "paused" || goal.phase === "blocked" || (goal.phase === "active" && goal.activation === "disarmed");
