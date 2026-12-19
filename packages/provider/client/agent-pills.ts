import type { PluginButtonContentProps, PluginButtonRegistration, PluginClientContext } from "@getpaseo/plugin/client";
import type { ComponentType } from "react";
import { agentStatesSubscription, type AgentUiState } from "../shared/agent-ui";
import { goalIcon, goalPhaseLabel, goalPillLabel } from "./goal-view";
import { jobRunning } from "./jobs";
import { routerShown } from "./router-pill";

const PROVIDER = "paseo-harness";
const RESUBSCRIBE_MS = 5_000;

type Host = Pick<PluginClientContext, "addComposerPill" | "subscribe" | "paseo" | "workspaceLayout">;
interface Shown {
  title: string;
  icon: string;
  label: string;
}
interface Pill {
  workspaceId: string;
  registration: PluginButtonRegistration;
  shown: Shown;
}

/**
 * Shows a Goal pill above the composer of every paseo-harness agent with a goal, a jobs pill
 * while it runs background jobs, and a Router pill while it uses a Model Router (ADR 35). The
 * plugin server sends every agent's state on each change. Opening a panel uses the default
 * reveal intent, so an already open tab is focused instead of opening another.
 */
export function followAgentStates(
  client: Host,
  RouterContent: ComponentType<PluginButtonContentProps>,
): () => void {
  const agents = new Map<string, string>();
  const goalPills = new Map<string, Pill>();
  const jobPills = new Map<string, Pill>();
  const routerPills = new Map<string, Pill>();
  const lifetime = new AbortController();
  let states: readonly AgentUiState[] = [];
  let stopped = false;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;

  const hide = (pills: Map<string, Pill>, agentId: string) => {
    pills.get(agentId)?.registration.remove();
    pills.delete(agentId);
  };

  /** Adds, relabels, or moves a pill. Only changed keys are updated, so an open popover stays open. */
  const place = (
    pills: Map<string, Pill>,
    id: string,
    agentId: string,
    workspaceId: string,
    shown: Shown,
    behavior: Parameters<Host["addComposerPill"]>[0]["button"]["behavior"],
  ) => {
    let pill = pills.get(agentId);
    if (pill && pill.workspaceId !== workspaceId) {
      hide(pills, agentId);
      pill = undefined;
    }
    if (!pill) {
      pills.set(agentId, { workspaceId, shown, registration: client.addComposerPill({ id, workspaceId, agentId, button: { ...shown, behavior } }) });
      return;
    }
    const patch = Object.fromEntries(Object.entries(shown).filter(([key, value]) => pill.shown[key as keyof Shown] !== value));
    pill.shown = shown;
    if (Object.keys(patch).length > 0) pill.registration.update(patch);
  };

  const apply = () => {
    const withGoal = new Set<string>();
    const withJobs = new Set<string>();
    const withRouter = new Set<string>();
    for (const state of states) {
      const workspaceId = agents.get(state.agentId);
      if (workspaceId === undefined) continue;
      const agentId = state.agentId;
      if (state.goal) {
        withGoal.add(agentId);
        place(
          goalPills,
          "goal",
          agentId,
          workspaceId,
          { title: goalPhaseLabel(state.goal), icon: goalIcon(state.goal), label: goalPillLabel(state.goal) },
          {
            kind: "action",
            onPress: () => {
              client.workspaceLayout(workspaceId).open({ panelId: "goal", params: { agentId } }, { placement: { type: "explorer" } });
            },
          },
        );
      }
      if (state.router && state.live) {
        withRouter.add(state.agentId);
        place(routerPills, "router", state.agentId, workspaceId, routerShown(state.router), { kind: "popover", Content: RouterContent });
      }
      const running = state.jobs.filter(jobRunning).length;
      if (running > 0) {
        withJobs.add(agentId);
        place(
          jobPills,
          "jobs",
          agentId,
          workspaceId,
          { title: "Background jobs", icon: "SquareTerminal", label: running === 1 ? "1 job" : `${running} jobs` },
          {
            kind: "action",
            onPress: () => {
              client.workspaceLayout(workspaceId).open({ panelId: "jobs", params: { agentId } }, { placement: { type: "explorer" } });
            },
          },
        );
      }
    }
    for (const agentId of [...goalPills.keys()]) if (!withGoal.has(agentId)) hide(goalPills, agentId);
    for (const agentId of [...routerPills.keys()]) if (!withRouter.has(agentId)) hide(routerPills, agentId);
    for (const agentId of [...jobPills.keys()]) if (!withJobs.has(agentId)) hide(jobPills, agentId);
  };

  const follow = () => {
    if (stopped) return;
    let retried = false;
    const retry = (error?: Error) => {
      if (stopped || retried) return;
      retried = true;
      if (error) console.error("Following paseo-harness agents failed", error);
      retryTimer = setTimeout(() => {
        retryTimer = undefined;
        follow();
      }, RESUBSCRIBE_MS);
    };
    const handle = client.subscribe(
      agentStatesSubscription,
      {},
      (event) => {
        if (stopped) return;
        states = event.agents;
        apply();
      },
      { signal: lifetime.signal, onClosed: ({ error }) => retry(error) },
    );
    handle.ready.catch((error: unknown) => retry(error instanceof Error ? error : new Error(String(error))));
  };

  const track = (agent: { id: string; provider: string; workspaceId?: string | null }): boolean => {
    if (agent.provider !== PROVIDER) return false;
    if (agent.workspaceId) agents.set(agent.id, agent.workspaceId);
    else agents.delete(agent.id);
    return true;
  };

  void client.paseo.agents
    .list({ subscribe: {}, signal: lifetime.signal })
    .then(({ subscription }) => {
      subscription.subscribe({
        snapshot: ({ entries }) => {
          agents.clear();
          for (const { agent } of entries) track(agent);
          apply();
        },
        update: (message) => {
          if (message.type !== "agent_update") return;
          const update = message.payload;
          if (update.kind === "remove") {
            agents.delete(update.agentId);
            hide(goalPills, update.agentId);
            hide(jobPills, update.agentId);
            hide(routerPills, update.agentId);
          } else if (track(update.agent)) apply();
        },
      });
      return undefined;
    })
    .catch((error: unknown) => {
      if (!stopped) console.error("Observing Paseo agents failed", error);
    });

  follow();

  return () => {
    stopped = true;
    lifetime.abort();
    if (retryTimer !== undefined) clearTimeout(retryTimer);
    for (const pill of [...goalPills.values(), ...jobPills.values(), ...routerPills.values()]) pill.registration.remove();
    goalPills.clear();
    jobPills.clear();
    routerPills.clear();
  };
}
