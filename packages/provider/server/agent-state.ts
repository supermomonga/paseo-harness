import type { HarnessState } from "./protocol.js";
import type { AgentUiState } from "../shared/agent-ui.js";

/** The latest goal and jobs each paseo-harness session reported, by Paseo agent. */
export class AgentStateStore {
  private readonly states = new Map<string, AgentUiState>();
  private readonly listeners = new Set<(states: AgentUiState[]) => void>();
  private pending = false;

  /** The agents with a goal, jobs, or a Model Router to show. */
  all(): AgentUiState[] {
    return [...this.states.values()].filter((state) => state.goal !== null || state.jobs.length > 0 || state.router !== null);
  }

  update(agentId: string, patch: Partial<HarnessState>): void {
    const current = this.states.get(agentId) ?? { agentId, live: true, goal: null, jobs: [], router: null };
    this.states.set(agentId, { ...current, ...patch, agentId, live: true });
    this.changed();
  }

  /** The session ended: keep the last goal, but no job can still run, and no Router serves it. */
  offline(agentId: string): void {
    const current = this.states.get(agentId);
    if (current === undefined) return;
    this.states.set(agentId, { ...current, live: false, jobs: [], router: null });
    this.changed();
  }

  forget(agentId: string): void {
    if (this.states.delete(agentId)) this.changed();
  }

  subscribe(listener: (states: AgentUiState[]) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Changes within one tick go out together. */
  private changed(): void {
    if (this.pending) return;
    this.pending = true;
    queueMicrotask(() => {
      this.pending = false;
      const states = this.all();
      for (const listener of this.listeners) listener(states);
    });
  }
}
