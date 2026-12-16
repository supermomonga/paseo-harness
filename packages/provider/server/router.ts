import type { PaseoApi } from "@getpaseo/client";
import { PROVIDER_ID, ROUTER_PROVIDER, type HostMessage, type RouteBlock, type RouterConfig, type RouterSharedState } from "./protocol.js";
import { mergeBlocks } from "../shared/router-rules.js";
import type { QuotaStore } from "./quota.js";

/** One running paseo-harness session, as the hub reaches it. */
export interface RouterSession {
  send(message: HostMessage): void;
  /** The session's model as Paseo names it, such as `router/flash`. */
  model(): string | undefined;
}

const BROADCAST_MS = 100;

/**
 * What every agent learns about Model Routers' Routes (ADR 35): the rests that failures leave and
 * the latest usage readings. Each session reports the rests it leaves, and every session receives
 * the whole state whenever it changes, so one agent's used-up quota moves the others along too.
 * The state lives in the plugin's memory only.
 */
export class RouterHub {
  private blocks: RouteBlock[] = [];
  private readonly sessions = new Set<RouterSession>();
  private timer: NodeJS.Timeout | undefined;
  private readonly stopQuotas: () => void;

  constructor(private readonly quotas: QuotaStore) {
    this.stopQuotas = quotas.subscribe(() => this.schedule());
  }

  state(now = Date.now()): RouterSharedState {
    this.blocks = mergeBlocks(this.blocks, [], now);
    return { blocks: [...this.blocks], readings: this.quotas.all() };
  }

  /** A session's Router rested a Route or provider. */
  block(block: RouteBlock): void {
    this.blocks = mergeBlocks(this.blocks, [block], Date.now());
    this.schedule();
  }

  /** A session that started; it receives the current state at once. */
  attach(session: RouterSession): () => void {
    this.sessions.add(session);
    this.sendTo(session, { type: "router.state", state: this.state() });
    return () => this.sessions.delete(session);
  }

  /** The Model Router tab saved Routers: every session uses them from its next request. */
  config(routers: RouterConfig[]): void {
    for (const session of this.sessions) this.sendTo(session, { type: "router.config", routers });
  }

  /** Running sessions whose model is each Router, by Router ID. */
  running(): Map<string, number> {
    const counts = new Map<string, number>();
    for (const session of this.sessions) {
      const id = routerIdOf(session.model());
      if (id !== undefined) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return counts;
  }

  dispose(): void {
    clearTimeout(this.timer);
    this.stopQuotas();
    this.sessions.clear();
  }

  private schedule(): void {
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      const state = this.state();
      for (const session of this.sessions) this.sendTo(session, { type: "router.state", state });
    }, BROADCAST_MS);
    this.timer.unref?.();
  }

  private sendTo(session: RouterSession, message: HostMessage): void {
    try {
      session.send(message);
    } catch {
      // A session that is ending drops the message; it detaches when its process exits.
    }
  }
}

/** The Router ID in a model ID such as `router/flash`, or undefined. */
export function routerIdOf(model: string | undefined | null): string | undefined {
  const prefix = `${ROUTER_PROVIDER}/`;
  return model?.startsWith(prefix) && model.length > prefix.length ? model.slice(prefix.length) : undefined;
}

const PAGE = 200;
const MAX_PAGES = 50;

/**
 * Paseo agents whose model is each Router, by Router ID, including ones with no running session:
 * deleting a Router makes their next request fail. Falls back to the running sessions when Paseo's
 * API is not at hand.
 */
export async function agentsUsingRouters(api: PaseoApi | undefined, hub: RouterHub): Promise<Record<string, number>> {
  if (api === undefined) return Object.fromEntries(hub.running());
  const counts = new Map<string, number>();
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const listed = await api.agents.list({ filter: { includeArchived: false }, page: { limit: PAGE, ...(cursor ? { cursor } : {}) } });
    for (const { agent } of listed.entries) {
      const { provider, model } = agent as { provider?: string; model?: string | null };
      // Paseo names the model either inside the provider ("paseo-harness/router/flash") or apart.
      const id =
        provider === PROVIDER_ID ? routerIdOf(model) : provider?.startsWith(`${PROVIDER_ID}/`) ? routerIdOf(provider.slice(PROVIDER_ID.length + 1)) : undefined;
      if (id !== undefined) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    if (!listed.pageInfo.hasMore || !listed.pageInfo.nextCursor) break;
    cursor = listed.pageInfo.nextCursor;
  }
  return Object.fromEntries(counts);
}
