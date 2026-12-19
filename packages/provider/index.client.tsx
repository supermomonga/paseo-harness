import type { PluginAgentCommandContext, PluginClientContext } from "@getpaseo/plugin/client";
import { followAgentStates } from "./client/agent-pills";
import { GoalPanel } from "./client/goal";
import { JobsPanel } from "./client/jobs";
import { MemoryPanel } from "./client/memory";
import { MemorySettingsTab } from "./client/memory-settings";
import { PluginsTab } from "./client/plugins-tab";
import { RouterPopover } from "./client/router-pill";
import { RouterTab } from "./client/router-tab";
import { ModelsTab } from "./client/models/ModelsTab";
import { RuntimeTab } from "./client/runtime";
import { TrajectoryPanel } from "./client/trajectory";

const PROVIDER = "paseo-harness";

/** Opens one of this plugin's agent panels, for paseo-harness agents only. */
function opener(panel: "goal" | "jobs" | "memory" | "trajectory") {
  return ({ agent, workspaceLayout }: PluginAgentCommandContext) => {
    if (agent.provider !== PROVIDER) throw new Error("This works in paseo-harness agents only.");
    workspaceLayout.open({ panelId: panel, params: { agentId: agent.id } }, { placement: { type: "explorer" } });
  };
}

export default function contribute(client: PluginClientContext): () => void {
  const removers = [
    client.addSettingsScreen({ id: "runtime", title: "Runtime", icon: "HardDriveDownload", Component: RuntimeTab }),
    client.addSettingsScreen({ id: "models", title: "Models", icon: "KeyRound", Component: ModelsTab }),
    client.addSettingsScreen({ id: "router", title: "Model Router", icon: "Route", Component: RouterTab }),
    client.addSettingsScreen({ id: "plugins", title: "Plugins", icon: "Puzzle", Component: PluginsTab }),
    client.addSettingsScreen({ id: "memory", title: "Memory", icon: "Brain", Component: MemorySettingsTab }),
    client.addAgentPanel({ id: "goal", title: "Goal", icon: "Goal", locations: ["explorer", "workspace"], Component: GoalPanel }),
    client.addAgentPanel({ id: "trajectory", title: "Trajectory", icon: "ChartGantt", locations: ["explorer", "workspace"], Component: TrajectoryPanel }),
    client.addAgentPanel({ id: "jobs", title: "Background jobs", icon: "SquareTerminal", locations: ["explorer", "workspace"], Component: JobsPanel }),
    client.addAgentPanel({ id: "memory", title: "Memory", icon: "Brain", locations: ["explorer", "workspace"], Component: MemoryPanel }),
    client.addCommandCenterItem({
      id: "open-goal",
      title: "Show the paseo-harness goal",
      icon: "Goal",
      keywords: ["goal", "objective", "rounds", "dsh"],
      context: "agent",
      onSelect: opener("goal"),
    }),
    client.addCommandCenterItem({
      id: "open-trajectory",
      title: "Show the paseo-harness trajectory",
      icon: "ChartGantt",
      keywords: ["trajectory", "timing", "tokens", "stats", "dsh"],
      context: "agent",
      onSelect: opener("trajectory"),
    }),
    client.addCommandCenterItem({
      id: "open-jobs",
      title: "Show paseo-harness background jobs",
      icon: "SquareTerminal",
      keywords: ["jobs", "background", "processes", "dsh"],
      context: "agent",
      onSelect: opener("jobs"),
    }),
    client.addSlashCommand({ name: "trajectory", description: "Show the paseo-harness trajectory", argumentHint: "", context: "agent", onSubmit: opener("trajectory") }),
    client.addSlashCommand({ name: "jobs", description: "Show paseo-harness background jobs", argumentHint: "", context: "agent", onSubmit: opener("jobs") }),
    client.addSlashCommand({ name: "memory", description: "View and edit paseo-harness auto memory", argumentHint: "", context: "agent", onSubmit: opener("memory") }),
    client.addCommandCenterItem({
      id: "open-memory",
      title: "Show paseo-harness auto memory",
      icon: "Brain",
      keywords: ["memory", "memories", "auto memory", "dsh"],
      context: "agent",
      onSelect: opener("memory"),
    }),
    followAgentStates(client, RouterPopover),
  ];
  return () => {
    for (const remove of removers) remove();
  };
}
