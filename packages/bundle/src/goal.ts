import type { Context } from "@deepseek-ai/cordis";
import type { Agent } from "@deepseek-ai/dsh-agent";
import type { GoalView } from "@deepseek-ai/dsh-goal";
import type { GoalState, HarnessQueries } from "@supermomonga/paseo-harness-protocol";

export function goalState(view: GoalView | undefined): GoalState | null {
  if (view === undefined) return null;
  return {
    id: String(view.id),
    revision: view.revision,
    objective: view.objective,
    phase: view.phase,
    activation: view.activation,
    ...(view.blockedReason ? { blockedReason: { code: view.blockedReason.code, message: view.blockedReason.message } } : {}),
    roundsStarted: view.roundsStarted,
    maxGoalRounds: view.maxGoalRounds,
    createdAt: view.createdAt,
    updatedAt: view.updatedAt,
  };
}

/** The goal of one agent, read and changed through dsh's goal service (as dsh's own GoalBar does). */
export class GoalController {
  constructor(
    private readonly ctx: Context,
    private readonly agent: () => Agent,
  ) {}

  current(): GoalState | null {
    return goalState(this.ctx.goals.get(this.agent()));
  }

  /** Calls `onChange` whenever the goal or its activation changes. */
  watch(agentCtx: Context, sessionId: () => string, onChange: () => void): () => void {
    const disposers = [
      agentCtx.on("goal/changed", () => onChange()),
      // Activation changes are not scoped to an agent; dsh tags them with the session.
      this.ctx.on("goal/activation-changed", (payload) => {
        if (String(payload.sessionId) === sessionId()) onChange();
      }),
    ];
    return () => {
      for (const dispose of disposers) dispose();
    };
  }

  act(params: HarnessQueries["goal.action"]["params"]): GoalState | null {
    const goals = this.ctx.goals;
    const agent = this.agent();
    if (params.action === "create") return goalState(goals.create(agent, { objective: params.objective }));
    const view = goals.get(agent);
    if (view === undefined) throw new Error("This session has no goal.");
    const ref = { id: view.id, revision: view.revision };
    switch (params.action) {
      case "pause":
        return goalState(goals.pause(agent, ref));
      case "resume":
        return goalState(goals.resume(agent, ref));
      case "complete":
        return goalState(goals.complete(agent, ref));
      case "edit":
        return goalState(goals.edit(agent, ref, { objective: params.objective }));
      case "clear":
        goals.clear(agent, ref);
        return null;
    }
  }
}
