import { describe, expect, test } from "bun:test";
import { AgentStateStore } from "./agent-state.js";
import { AgentUiStateSchema, agentStatesSubscription } from "../shared/agent-ui.js";

describe("agent UI state", () => {
  test("includes an agent that has only auto memory state, and clears running when offline", () => {
    const store = new AgentStateStore();
    store.update("agent-1", {
      goal: null,
      jobs: [],
      router: null,
      memory: {
        projectKey: "--project-0123456789--",
        extraction: { running: true, error: "Auto memory changed while the extraction was running." },
      },
    });
    store.update("agent-2", { goal: null, jobs: [], router: null });
    expect(store.all().map((state) => state.agentId)).toEqual(["agent-1"]);
    expect(store.all()[0]).toMatchObject({
      memory: {
        projectKey: "--project-0123456789--",
        extraction: { running: true, error: "Auto memory changed while the extraction was running." },
      },
    });

    store.offline("agent-1");
    expect(store.all()[0]).toMatchObject({
      live: false,
      memory: {
        projectKey: "--project-0123456789--",
        extraction: { running: false, error: "Auto memory changed while the extraction was running." },
      },
    });
  });

  test("serializes memory extraction state through the agents.state schema", () => {
    const store = new AgentStateStore();
    store.update("agent-1", {
      goal: null,
      jobs: [],
      router: null,
      memory: {
        projectKey: "--project-0123456789--",
        extraction: {
          running: false,
          last: {
            at: "2026-12-20T00:00:00.000Z",
            outcome: "error",
            message: "The extraction model request failed.",
            attempts: 2,
            finish: "max-tokens",
            droppedTurns: { from: 1, to: 2 },
            usage: { inputTokens: 10, outputTokens: 20, reasoningTokens: 5 },
          },
          error: "The extraction model request failed.",
        },
      },
    });
    const state = store.all()[0]!;
    expect(AgentUiStateSchema.parse(state)).toEqual(state);
    expect(agentStatesSubscription.event.parse({ agents: [state] }).agents).toEqual([state]);
  });

  test("serializes a job's description through the agents.state schema", () => {
    const store = new AgentStateStore();
    store.update("agent-1", {
      goal: null,
      jobs: [{ id: "bash-1", kind: "bash", label: "sleep 3", description: "Wait for the build", status: "running", startedAt: 1, outputBytes: 0 }],
      router: null,
    });
    const state = store.all()[0]!;
    expect(AgentUiStateSchema.parse(state).jobs[0]?.description).toBe("Wait for the build");
  });
});
