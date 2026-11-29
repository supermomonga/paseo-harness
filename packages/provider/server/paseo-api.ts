import type { PaseoApi } from "@getpaseo/client";
import { HarnessError } from "./errors.js";

/**
 * Paseo hands its API to hook and RPC handlers, not to provider connections (ADR 7). The plugin
 * keeps the object it receives in its `agent.open.before` hook, which runs before every session
 * of this Provider opens.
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

  labels(agentId: string): Readonly<Record<string, string>> | undefined {
    return this.agentLabels.get(agentId);
  }
}
