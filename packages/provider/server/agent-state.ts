import type { HarnessState } from "./protocol.js";
import type { AgentUiState } from "../shared/agent-ui.js";

/** The latest goal and jobs each paseo-harness session reported, by Paseo agent. */
export class AgentStateStore {
  private readonly states = new Map<string, AgentUiState>();
  private readonly listeners = new Set<(states: AgentUiState[]) => void>();
  private pending = false;

  /** The agents with a goal, jobs, a Model Router, or auto memory state to show. */
  all(): AgentUiState[] {
    return [...this.states.values()].filter((state) => this.visible(state));
  }

  /** One agent's state, or null when it has nothing to show. */
  get(agentId: string): AgentUiState | null {
    const state = this.states.get(agentId);
    return state !== undefined && this.visible(state) ? state : null;
  }

  update(agentId: string, patch: Partial<HarnessState>): void {
    const current = this.states.get(agentId) ?? { agentId, live: true, goal: null, jobs: [], router: null, memory: null };
    this.states.set(agentId, { ...current, ...patch, agentId, live: true });
    this.changed();
  }

  /** The session ended: keep the last goal and memory result, but no job or extraction can still run. */
  offline(agentId: string): void {
    const current = this.states.get(agentId);
    if (current === undefined) return;
    const memory =
      current.memory === null
        ? null
        : {
            ...current.memory,
            ...(current.memory.extraction !== undefined
              ? { extraction: { ...current.memory.extraction, running: false } }
              : {}),
          };
    this.states.set(agentId, { ...current, live: false, jobs: [], router: null, memory });
    this.changed();
  }

  forget(agentId: string): void {
    if (this.states.delete(agentId)) this.changed();
  }

  subscribe(listener: (states: AgentUiState[]) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  subscribeAgent(agentId: string, listener: (state: AgentUiState | null) => void): () => void {
    let previous = this.get(agentId);
    return this.subscribe(() => {
      const next = this.get(agentId);
      if (next === previous) return;
      previous = next;
      listener(next);
    });
  }

  private visible(state: AgentUiState): boolean {
    return state.goal !== null || state.jobs.length > 0 || state.router !== null || state.memory !== null;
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
