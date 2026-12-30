import type { PluginAgentCommandContext, PluginClientContext } from "@getpaseo/plugin/client";
import { GoalPill, JobsPill, RouterPill } from "./client/agent-pills";
import { AutoMemoryFooterItem } from "./client/auto-memory-footer";
import { BuiltInToolsTab } from "./client/built-in-tools-tab";
import { GoalPanel } from "./client/goal";
import { JobsPanel } from "./client/jobs";
import { MemoryPanel } from "./client/memory";
import { MemorySettingsTab } from "./client/memory-settings";
import { HarnessProfileItem, NewWorkspaceProject } from "./client/profiles/composer";
import { ProfilesTab } from "./client/profiles/ProfilesTab";
import { RouterTab } from "./client/router-tab";
import { ModelsTab } from "./client/models/ModelsTab";
import { RuntimeTab } from "./client/runtime";
import { TrajectoryPanel } from "./client/trajectory";

const PROVIDER = "paseo-harness";
const PANEL_MIN_WIDTH = 360;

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
    client.addSettingsScreen({ id: "profiles", title: "Harness profiles", icon: "Layers", Component: ProfilesTab }),
    client.addSettingsScreen({ id: "plugins", title: "Built-in tools", icon: "Wrench", Component: BuiltInToolsTab }),
    client.addSettingsScreen({ id: "memory", title: "Memory", icon: "Brain", Component: MemorySettingsTab }),
    client.addAgentPanel({ id: "goal", title: "Goal", icon: "Goal", locations: ["explorer", "workspace"], minWidth: PANEL_MIN_WIDTH, Component: GoalPanel }),
    client.addAgentPanel({ id: "trajectory", title: "Trajectory", icon: "ChartGantt", locations: ["explorer", "workspace"], minWidth: PANEL_MIN_WIDTH, Component: TrajectoryPanel }),
    client.addAgentPanel({ id: "jobs", title: "Background jobs", icon: "SquareTerminal", locations: ["explorer", "workspace"], minWidth: PANEL_MIN_WIDTH, Component: JobsPanel }),
    client.addAgentPanel({ id: "memory", title: "Memory", icon: "Brain", locations: ["explorer", "workspace"], minWidth: PANEL_MIN_WIDTH, Component: MemoryPanel }),
    client.addAction({
      id: "open-goal",
      title: "Show the paseo-harness goal",
      icon: "Goal",
      context: "agent",
      run: opener("goal"),
    }),
    client.addAction({
      id: "open-trajectory",
      title: "Show the paseo-harness trajectory",
      icon: "ChartGantt",
      context: "agent",
      run: opener("trajectory"),
    }),
    client.addAction({
      id: "open-jobs",
      title: "Show paseo-harness background jobs",
      icon: "SquareTerminal",
      context: "agent",
      run: opener("jobs"),
    }),
    client.addAction({
      id: "open-memory",
      title: "Show paseo-harness auto memory",
      icon: "Brain",
      context: "agent",
      run: opener("memory"),
    }),
    client.addCommandCenterItem({
      id: "open-goal",
      action: "open-goal",
      keywords: ["goal", "objective", "rounds", "dsh"],
    }),
    client.addCommandCenterItem({
      id: "open-trajectory",
      action: "open-trajectory",
      keywords: ["trajectory", "timing", "tokens", "stats", "dsh"],
    }),
    client.addCommandCenterItem({
      id: "open-jobs",
      action: "open-jobs",
      keywords: ["jobs", "background", "processes", "dsh"],
    }),
    client.addCommandCenterItem({
      id: "open-memory",
      action: "open-memory",
      keywords: ["memory", "memories", "auto memory", "dsh"],
    }),
    client.addSlashCommand({ name: "trajectory", description: "Show the paseo-harness trajectory", argumentHint: "", context: "agent", onSubmit: opener("trajectory") }),
    client.addSlashCommand({ name: "jobs", description: "Show paseo-harness background jobs", argumentHint: "", context: "agent", onSubmit: opener("jobs") }),
    client.addSlashCommand({ name: "memory", description: "View and edit paseo-harness auto memory", argumentHint: "", context: "agent", onSubmit: opener("memory") }),
    client.addComposerItem({ id: "harness-profile", Component: HarnessProfileItem }),
    client.addNewWorkspaceItem({ id: "harness-profile-project", Component: NewWorkspaceProject }),
    client.addComposerPillItem({ id: "goal", title: "Goal", Component: GoalPill }),
    client.addComposerPillItem({ id: "jobs", title: "Background jobs", Component: JobsPill }),
    client.addComposerPillItem({ id: "router", title: "Model Router", Component: RouterPill }),
  ];
  const cleanup = () => {
    for (const remove of removers) remove();
  };
  // Paseo 0.20.0-0.20.2 has no chat footer slot; keep the rest of the plugin working there.
  if (!client.addChatFooterItem) return cleanup;
  const removeMemoryFooter = client.addChatFooterItem({
    id: "memory-status",
    Component: AutoMemoryFooterItem,
  });
  return () => {
    removeMemoryFooter();
    cleanup();
  };
}
