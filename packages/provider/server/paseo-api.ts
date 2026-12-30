import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { HarnessError } from "./errors.js";

/**
 * Paseo's API as the plugin SDK hands it to handlers. The types come through `@getpaseo/plugin`
 * because Paseo only lets a plugin import types from packages it installs, and `@getpaseo/client`
 * is a development dependency.
 */
export type PaseoApi = PluginHandlerContext["paseo"];
export type PaseoAgentHandle = ReturnType<PaseoApi["agents"]["ref"]>;
type AgentRefetch = Awaited<ReturnType<ReturnType<PaseoApi["agents"]["ref"]>["refresh"]>>;
export type PaseoAgentSnapshot = NonNullable<NonNullable<AgentRefetch>["agent"]>;

/** Paseo 0.23's service-account API, or undefined on older Paseo releases. */
export function servicePaseoOf(server: PluginServerContext): PaseoApi | undefined {
  return (server as { paseo?: PaseoApi }).paseo;
}

/**
 * Refreshes one agent through the caller-scoped API. Paseo 0.23 refuses agents outside the
 * caller's SessionScope here; older releases return any agent.
 */
export async function refreshAgentSnapshot(
  context: Pick<PluginHandlerContext, "paseo">,
  agentId: string,
): Promise<PaseoAgentSnapshot> {
  let refreshed: AgentRefetch;
  try {
    refreshed = await context.paseo.agents.ref(agentId).refresh();
  } catch (error) {
    throw new HarnessError("AGENT_NOT_AVAILABLE", "The Paseo agent is not available. Reopen the agent and try again.", {
      cause: error,
    });
  }
  const snapshot = refreshed?.agent;
  if (snapshot === undefined || snapshot === null) {
    throw new HarnessError("AGENT_NOT_AVAILABLE", "The Paseo agent is not available. Reopen the agent and try again.");
  }
  return snapshot;
}

/**
 * Paseo hands its API to hook and RPC handlers, not to provider connections (ADR 7). Paseo 0.23
 * also gives the plugin a service-account API as `server.paseo` (ADR 64); older releases keep the
 * object received in notification hooks such as `agent.turn.before`, which never make Paseo reopen
 * agents, unlike `agent.open.before`.
 */
export class PaseoApiHolder {
  private api: PaseoApi | undefined;
  private serviceApi: PaseoApi | undefined;
  private readonly agentLabels = new Map<string, Readonly<Record<string, string>>>();

  /** Paseo 0.23's `server.paseo`; it outlives handlers and is the plugin's service account. */
  rememberService(api: PaseoApi): void {
    this.serviceApi = api;
  }

  remember(api: PaseoApi): void {
    if (this.serviceApi === undefined) this.api = api;
  }

  get(): PaseoApi {
    const api = this.serviceApi ?? this.api;
    if (api === undefined)
      throw new HarnessError(
        "PASEO_API_UNAVAILABLE",
        "The paseo-harness plugin has not received Paseo's API yet. Reopen the agent and try again.",
      );
    return api;
  }

  /** Labels of an agent as Paseo reported them when it last opened. */
  rememberLabels(agentId: string, labels: Readonly<Record<string, string>>): void {
    this.agentLabels.set(agentId, labels);
  }

  /** An agent's labels: remembered ones, or Paseo's answer within `timeoutMs`. */
  async labels(agentId: string, timeoutMs = 3_000): Promise<Readonly<Record<string, string>> | undefined> {
    const known = this.agentLabels.get(agentId);
    const api = this.serviceApi ?? this.api;
    if (known !== undefined || api === undefined) return known;
    const refreshed = await Promise.race([
      api.agents
        .ref(agentId)
        .refresh()
        .catch(() => null),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
    ]);
    const labels = refreshed?.agent.labels;
    if (labels) this.agentLabels.set(agentId, labels);
    return labels;
  }
}
