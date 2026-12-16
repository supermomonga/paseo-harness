import { routeAvailability, routeKey, waitText, type RouterConfig, type RouterRoute, type SharedRouteState, type UsageReading } from "./router-rules.js";

/** What the Model Router tab and the Router pill show (ADR 35), as plain functions. */

/** A Route's usage, from its provider's latest reading: the plan's windows and this model's own. */
export function routeUsageText(route: { provider: string; model: string }, readings: readonly UsageReading[]): string | undefined {
  const reading = readings.find((candidate) => candidate.provider === route.provider);
  if (reading?.result.status !== "available") return undefined;
  const parts: string[] = [];
  for (const window of reading.result.windows) {
    if (window.id === "free-today") continue;
    const own = window.id.startsWith("model:");
    if (own && window.id.split(":")[1] !== route.model) continue;
    if (!own && window.summary === false) continue;
    if (typeof window.usedPct !== "number") continue;
    parts.push(`${window.shortLabel ?? window.label} ${Math.round(window.usedPct)}%`);
  }
  for (const balance of reading.result.balances ?? [])
    parts.push(`${balance.label ?? "Balance"} ${balance.unit === "usd" ? `$${balance.remaining.toFixed(2)}` : balance.remaining}`);
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

export type RouteState = { tone: "success" | "notice" | "muted" | "error"; text: string };

/** Whether a Route of a Router can serve now, in words. */
export function routeStateOf(route: RouterRoute, known: boolean, shared: SharedRouteState, now: number): RouteState {
  if (!known) return { tone: "error", text: "dsh does not list this model now, so the Router skips it" };
  if (!route.enabled) return { tone: "muted", text: "Off" };
  const availability = routeAvailability(route, shared, now);
  if (availability.ready) return { tone: "success", text: "Ready" };
  return { tone: "notice", text: `Resting: ${availability.reason ?? "unavailable"}, back in ${waitText((availability.until ?? now) - now)}` };
}

/** The Route a Router would use now, or undefined when every switched-on Route rests. */
export function firstReady(router: RouterConfig, known: ReadonlySet<string>, shared: SharedRouteState, now: number): RouterRoute | undefined {
  return router.routes.find((route) => route.enabled && known.has(routeKey(route)) && routeAvailability(route, shared, now).ready);
}

/** A copy of a Router under a free ID and a new name. */
export function duplicateRouter(router: RouterConfig, taken: readonly string[]): RouterConfig {
  const base = `${router.id}-copy`.slice(0, 64);
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base.slice(0, 60)}-${n}`;
  return { ...router, id, name: `${router.name} (copy)`.slice(0, 80), routes: router.routes.map((route) => ({ ...route })) };
}

/** The Routers with one added, or one replaced by ID. */
export function upsertRouter(routers: readonly RouterConfig[], router: RouterConfig): RouterConfig[] {
  const at = routers.findIndex((candidate) => candidate.id === router.id);
  return at < 0 ? [...routers, router] : routers.map((candidate, index) => (index === at ? router : candidate));
}
