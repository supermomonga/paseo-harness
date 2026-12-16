import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { HarnessError } from "./errors.js";

/**
 * Paseo's API as the plugin SDK hands it to handlers. The types come through `@getpaseo/plugin`
 * because Paseo only lets a plugin import types from packages it installs, and `@getpaseo/client`
 * is a development dependency.
 */
export type PaseoApi = PluginHandlerContext["paseo"];
export type PaseoAgentHandle = ReturnType<PaseoApi["agents"]["ref"]>;

/**
 * Paseo hands its API to hook and RPC handlers, not to provider connections (ADR 7). The plugin
 * keeps the object it receives in notification hooks such as `agent.turn.before`, which never make
 * Paseo reopen agents, unlike `agent.open.before`.
 */
export class PaseoApiHolder {
  private api: PaseoApi | undefined;
  private readonly agentLabels = new Map<string, Readonly<Record<string, string>>>();

  remember(api: PaseoApi): void {
    this.api = api;
  }

  get(): PaseoApi {
    if (this.api === undefined)
      throw new HarnessError(
        "PASEO_API_UNAVAILABLE",
        "The paseo-harness plugin has not received Paseo's API yet. Reopen the agent and try again.",
      );
    return this.api;
  }

  /** Labels of an agent as Paseo reported them when it last opened. */
  rememberLabels(agentId: string, labels: Readonly<Record<string, string>>): void {
    this.agentLabels.set(agentId, labels);
  }

  /** An agent's labels: remembered ones, or Paseo's answer within `timeoutMs`. */
  async labels(agentId: string, timeoutMs = 3_000): Promise<Readonly<Record<string, string>> | undefined> {
    const known = this.agentLabels.get(agentId);
    if (known !== undefined || this.api === undefined) return known;
    const refreshed = await Promise.race([
      this.api.agents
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
