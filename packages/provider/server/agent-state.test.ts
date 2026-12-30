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
    expect(agentStatesSubscription.event.parse({ state }).state).toEqual(state);
    expect(agentStatesSubscription.event.parse({ state: null }).state).toBeNull();
    expect(agentStatesSubscription.input.parse({ agentId: "agent-1" })).toEqual({ agentId: "agent-1" });
  });

  test("reports one agent's state and ignores changes to other agents", async () => {
    const store = new AgentStateStore();
    const seen: Array<string | null> = [];
    const release = store.subscribeAgent("agent-1", (state) => seen.push(state?.agentId ?? null));
    store.update("agent-2", { goal: null, jobs: [], router: null });
    await Promise.resolve();
    expect(seen).toEqual([]);
    store.update("agent-1", { goal: null, jobs: [], router: null, memory: { projectKey: "key" } });
    await Promise.resolve();
    expect(seen).toEqual(["agent-1"]);
    expect(store.get("agent-1")?.memory?.projectKey).toBe("key");
    expect(store.get("agent-2")).toBeNull();
    release();
    store.offline("agent-1");
    await Promise.resolve();
    expect(seen).toEqual(["agent-1"]);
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
