import { describe, expect, test } from "bun:test";
import type { PluginHandlerContext, PluginServerContext, PluginSubscriptionContext } from "@getpaseo/plugin/server";
import {
  agentStatesSubscription,
  goalActionRpc,
  jobKillRpc,
  jobOutputRpc,
  trajectoryDetailRpc,
  trajectoryListRpc,
} from "../shared/agent-ui.js";
import { AgentStateStore } from "./agent-state.js";
import { registerAgentUi } from "./agent-ui.js";
import { SessionDirectory } from "./connection.js";

class FakeServer {
  readonly handlers = new Map<string, (input: unknown, context: PluginHandlerContext) => unknown>();

  handle(contract: { name: string }, handler: (input: unknown, context: PluginHandlerContext) => unknown): void {
    this.handlers.set(contract.name, handler);
  }
}

function contextFor(refresh: () => Promise<unknown>): PluginHandlerContext {
  return {
    paseo: { agents: { ref: () => ({ refresh }) } },
  } as unknown as PluginHandlerContext;
}

const denied = async (): Promise<never> => {
  throw new Error("access_denied");
};

function setup() {
  const server = new FakeServer();
  const directory = new SessionDirectory();
  const states = new AgentStateStore();
  const queries: Array<{ method: string; params: unknown }> = [];
  directory.add({
    context: { agentId: "agent-1" },
    process: { alive: true },
    closing: false,
    query: async (method: string, params: unknown) => {
      queries.push({ method, params });
      return { goal: null };
    },
  } as unknown as Parameters<SessionDirectory["add"]>[0]);
  registerAgentUi(server as unknown as PluginServerContext, directory, states);
  return { server, states, queries };
}

describe("agent UI RPC access", () => {
  test("refuses RPCs for an agent the caller cannot refresh", async () => {
    const { server, queries } = setup();
    const context = contextFor(denied);
    for (const [contract, input] of [
      [goalActionRpc, { agentId: "agent-1", action: "pause" }],
      [jobOutputRpc, { agentId: "agent-1", jobId: "job-1" }],
      [jobKillRpc, { agentId: "agent-1", jobId: "job-1" }],
      [trajectoryListRpc, { agentId: "agent-1" }],
      [trajectoryDetailRpc, { agentId: "agent-1", seq: 1 }],
    ] as const) {
      const handler = server.handlers.get(contract.name);
      if (handler === undefined) throw new Error(`missing handler ${contract.name}`);
      await expect(Promise.resolve(handler(input, context))).rejects.toThrow(/not available/u);
    }
    expect(queries).toEqual([]);
  });

  test("checks access once and forwards allowed RPCs to the live session", async () => {
    const { server, queries } = setup();
    const context = contextFor(async () => ({ agent: { id: "agent-1" } }));
    const call = (name: string, input: unknown) => {
      const handler = server.handlers.get(name);
      if (handler === undefined) throw new Error(`missing handler ${name}`);
      return handler(input, context) as Promise<unknown>;
    };
    await call("goal.action", { agentId: "agent-1", action: "edit", objective: "Ship it" });
    await call("jobs.output", { agentId: "agent-1", jobId: "job-1", from: 2 });
    await call("jobs.kill", { agentId: "agent-1", jobId: "job-1" });
    await call("trajectory.list", { agentId: "agent-1" });
    await call("trajectory.detail", { agentId: "agent-1", seq: 3 });
    expect(queries).toEqual([
      { method: "goal.action", params: { action: "edit", objective: "Ship it" } },
      { method: "jobs.output", params: { jobId: "job-1", from: 2 } },
      { method: "jobs.kill", params: { jobId: "job-1" } },
      { method: "trajectory.list", params: {} },
      { method: "trajectory.detail", params: { seq: 3 } },
    ]);
  });
});

describe("agents.state subscription", () => {
  test("pushes only the subscribed agent's state and stops on abort", async () => {
    const { server, states } = setup();
    const controller = new AbortController();
    const pushed: Array<{ state: unknown }> = [];
    const context = {
      ...contextFor(async () => ({ agent: { id: "agent-1" } })),
      push: async (event: { state: unknown }) => {
        pushed.push(event);
      },
      signal: controller.signal,
    } as unknown as PluginSubscriptionContext;
    const handler = server.handlers.get(agentStatesSubscription.name);
    if (handler === undefined) throw new Error("missing agents.state handler");
    const cleanup = (await handler({ agentId: "agent-1" }, context)) as (() => void) | undefined;
    expect(typeof cleanup).toBe("function");
    expect(pushed).toEqual([{ state: null }]);

    states.update("agent-1", { goal: null, jobs: [], router: null, memory: { projectKey: "key" } });
    await Promise.resolve();
    expect(pushed.at(-1)).toMatchObject({ state: { agentId: "agent-1", memory: { projectKey: "key" } } });

    const count = pushed.length;
    states.update("agent-2", { goal: null, jobs: [], router: null, memory: { projectKey: "other" } });
    await Promise.resolve();
    expect(pushed).toHaveLength(count);

    controller.abort();
    cleanup?.();
    states.offline("agent-1");
    await Promise.resolve();
    expect(pushed).toHaveLength(count);
  });

  test("refuses a subscription for an agent the caller cannot refresh", async () => {
    const { server } = setup();
    const handler = server.handlers.get(agentStatesSubscription.name);
    if (handler === undefined) throw new Error("missing agents.state handler");
    const context = {
      ...contextFor(denied),
      push: async () => {},
      signal: new AbortController().signal,
    } as unknown as PluginSubscriptionContext;
    await expect(Promise.resolve(handler({ agentId: "agent-1" }, context))).rejects.toThrow(/not available/u);
  });
});
