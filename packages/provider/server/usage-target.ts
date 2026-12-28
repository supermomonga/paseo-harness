import type { UsageScope } from "@getpaseo/plugin/server/usage";
import { PROVIDER_ID, ROUTER_PROVIDER } from "./protocol.js";

/** The model provider each running session uses, keyed by Paseo agent (ADR 52). */
export class UsageTargets {
  private readonly targets = new Map<string, { sessionId: string; provider: string | null }>();

  set(agentId: string, sessionId: string, provider: string | null): void {
    this.targets.set(agentId, { sessionId, provider });
  }

  get(agentId: string | undefined): string | null | undefined {
    if (agentId === undefined) return undefined;
    const target = this.targets.get(agentId);
    return target === undefined ? undefined : target.provider;
  }

  forget(agentId: string | undefined, sessionId: string): void {
    if (agentId === undefined) return;
    if (this.targets.get(agentId)?.sessionId === sessionId) this.targets.delete(agentId);
  }
}

function modelProviderOf(model: string | undefined): string | undefined {
  if (model === undefined || model === "") return undefined;
  const slash = model.indexOf("/");
  if (slash <= 0 || slash === model.length - 1) return undefined;
  return model.slice(0, slash);
}

/**
 * The model provider a usage source should answer for: undefined for a host-wide lookup that
 * includes every provider, null when the scope belongs to another Paseo provider or a Router
 * session's provider cannot be resolved, or the provider ID of the session's model or active
 * Router Route.
 */
export function usageTargetOfScope(scope: UsageScope, targets?: UsageTargets): string | null | undefined {
  if (scope.kind !== "session") return undefined;
  if (scope.provider !== PROVIDER_ID) return null;
  if (scope.model === undefined) return undefined;
  const provider = modelProviderOf(scope.model);
  if (provider === undefined) return undefined;
  if (provider !== ROUTER_PROVIDER) return provider;
  return targets?.get(scope.env.PASEO_AGENT_ID) ?? null;
}

/** Whether this source covers the scope: host-wide lists allow every provider, a session only its model provider. */
export function usageScopeMatchesProvider(scope: UsageScope, provider: string, targets?: UsageTargets): boolean {
  const target = usageTargetOfScope(scope, targets);
  return target === undefined || target === provider;
}
