import type { Context } from "@deepseek-ai/cordis";
import { credentialRef } from "@deepseek-ai/dsh-credentials";
import type { QuotaReading, QuotaWindowState } from "@supermomonga/paseo-harness-protocol";
import { activePlan, KEY_REFS, planName, rememberPlan } from "./commandcode-catalog.js";
import { proxyRouteHeaders } from "./provider-proxy.js";

/**
 * Subscription usage of model providers that publish it, read inside dsh so the key stays in dsh's
 * credential store (ADR 18). dsh and pi-ai have no such interface, and OpenCode Go's responses
 * carry no rate-limit headers, so each provider's usage endpoint is asked directly.
 */

const TIMEOUT_MS = 15_000;
const USER_AGENT = "paseo-harness";

interface QuotaSource {
  /** The settings namespace and path of the provider's profile, whose `apiKeyEnv` names the key. */
  profile: { ns: string; path: readonly string[] };
  /** The credential references to try when the profile names none, in order. */
  fallbackRefs: readonly string[];
  read(key: string, signal: AbortSignal): Promise<QuotaReading["result"]>;
}

/** OpenCode Go's three limits: a rolling 5 hours, the week, and the month, in percent used. */
export function openCodeGoWindows(body: unknown): QuotaWindowState[] {
  const usage = (body as { usage?: Record<string, { status?: unknown; percent?: unknown; resetsAt?: unknown }> } | null)?.usage;
  if (!usage || typeof usage !== "object") throw new Error("OpenCode Go answered without a usage object");
  const meters = [
    { id: "rolling", label: "5-hour limit", shortLabel: "5h", durationSeconds: 5 * 3600 },
    { id: "weekly", label: "Weekly limit", shortLabel: "wk", durationSeconds: 7 * 86400 },
    { id: "monthly", label: "Monthly limit", shortLabel: "mo" },
  ];
  return meters.flatMap((meter) => {
    const value = usage[meter.id];
    if (!value || typeof value.percent !== "number") return [];
    return [
      {
        ...meter,
        usedPct: Math.max(0, Math.min(100, value.percent)),
        limited: value.status === "rate-limited",
        ...(typeof value.resetsAt === "string" ? { resetsAt: value.resetsAt } : {}),
      },
    ];
  });
}

const SOURCES: Record<string, QuotaSource> = {
  "opencode-go": {
    profile: { ns: "llm-pi-ai", path: ["providers", "opencode-go"] },
    fallbackRefs: ["OPENCODE_API_KEY"],
    async read(key, signal) {
      const response = await fetch("https://opencode.ai/inference/go/v1/usage", {
        headers: { authorization: `Bearer ${key}`, accept: "application/json", "user-agent": USER_AGENT, ...proxyRouteHeaders("opencode-go") },
        signal,
      });
      const text = await response.text();
      if (response.status === 401 || response.status === 403) {
        let message = `OpenCode Go answered ${response.status}`;
        try {
          message = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? message;
        } catch {
          // Keep the status line.
        }
        return { status: "rejected", httpStatus: response.status, message };
      }
      if (!response.ok) return { status: "error", message: `OpenCode Go answered ${response.status}` };
      return { status: "available", windows: openCodeGoWindows(JSON.parse(text)) };
    },
  },
  commandcode: {
    profile: { ns: "llm-commandcode", path: [] },
    fallbackRefs: KEY_REFS,
    async read(key, signal) {
      const get = async (path: string): Promise<{ status: number; body: unknown }> => {
        const response = await fetch(`https://api.commandcode.ai${path}`, {
          headers: { authorization: `Bearer ${key}`, accept: "application/json", "user-agent": USER_AGENT, ...proxyRouteHeaders("commandcode") },
          signal,
        });
        const text = await response.text();
        let body: unknown;
        try {
          body = JSON.parse(text);
        } catch {
          body = undefined;
        }
        return { status: response.status, body };
      };
      const whoami = await get("/alpha/whoami");
      if (whoami.status === 401 || whoami.status === 403)
        return { status: "rejected", httpStatus: whoami.status, message: errorMessageOf(whoami.body) ?? `Command Code answered ${whoami.status}` };
      if (whoami.status !== 200) return { status: "error", message: `Command Code answered ${whoami.status}` };
      const orgId = (unwrap(whoami.body) as { org?: { id?: unknown } } | undefined)?.org?.id;
      const query = typeof orgId === "string" && orgId !== "" ? `?orgId=${encodeURIComponent(orgId)}` : "";
      const [credits, subscription] = await Promise.all([get(`/alpha/billing/credits${query}`), get(`/alpha/billing/subscriptions${query}`)]);
      if (credits.status === 401 || credits.status === 403)
        return { status: "rejected", httpStatus: credits.status, message: errorMessageOf(credits.body) ?? `Command Code answered ${credits.status}` };
      if (credits.status !== 200) return { status: "error", message: `Command Code's credits answered ${credits.status}` };
      // The route lists the models the plan includes (ADR 20); this keeps its reading fresh.
      if (subscription.status === 200) await rememberPlan(key, activePlan(subscription.body));
      return { status: "available", ...commandCodeUsage(credits.body, subscription.status === 200 ? subscription.body : undefined) };
    },
  },
};

const unwrap = (body: unknown): unknown => (body && typeof body === "object" && "data" in body && (body as { data?: unknown }).data && typeof (body as { data?: unknown }).data === "object" ? (body as { data: unknown }).data : body);

function errorMessageOf(body: unknown): string | undefined {
  const error = (body as { error?: unknown } | undefined)?.error;
  if (typeof error === "string") return error;
  const message = (error as { message?: unknown } | undefined)?.message ?? (body as { message?: unknown } | undefined)?.message;
  return typeof message === "string" ? message : undefined;
}

/** A reset time as seconds, milliseconds, or ISO text, in ISO 8601. */
function resetIso(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim() !== "" && !/^\d+$/u.test(value.trim())) {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? undefined : new Date(parsed).toISOString();
  }
  const number = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  if (!Number.isFinite(number) || number <= 0) return undefined;
  return new Date(number >= 1e12 ? number : number * 1000).toISOString();
}

/** Command Code's credits and subscription answers as usage windows, credits, and the plan. */
export function commandCodeUsage(creditsBody: unknown, subscriptionBody: unknown): {
  windows: QuotaWindowState[];
  planLabel?: string;
  balances?: Array<{ id: string; label: string; remaining: number; unit: "usd" }>;
} {
  const root = (creditsBody ?? {}) as Record<string, unknown>;
  const inner = unwrap(creditsBody) as Record<string, unknown> | undefined;
  const limits = (root.windowLimits ?? inner?.windowLimits ?? {}) as Record<string, { used?: unknown; cap?: unknown; resetAt?: unknown }>;
  const meters = [
    { key: "fiveHour", id: "rolling", label: "5-hour limit", shortLabel: "5h", durationSeconds: 5 * 3600 },
    { key: "weekly", id: "weekly", label: "Weekly limit", shortLabel: "wk", durationSeconds: 7 * 86400 },
  ];
  const windows = meters.flatMap(({ key, ...meter }) => {
    const value = limits[key];
    const used = Number(value?.used ?? 0);
    const cap = Number(value?.cap ?? 0);
    if (!value || (!(used > 0) && !(cap > 0))) return [];
    const usedPct = cap > 0 ? Math.max(0, Math.min(100, (used / cap) * 100)) : 100;
    const resetsAt = resetIso(value.resetAt);
    return [{ ...meter, usedPct, limited: cap > 0 && used >= cap, ...(resetsAt ? { resetsAt } : {}) }];
  });
  const credits = (root.credits ?? inner?.credits ?? inner) as Record<string, unknown> | undefined;
  const amounts = ["monthlyCredits", "purchasedCredits", "freeCredits"].map((key) => Number(credits?.[key] ?? Number.NaN)).filter((amount) => Number.isFinite(amount));
  const plan = subscriptionBody === undefined ? null : activePlan(subscriptionBody);
  return {
    windows,
    ...(plan !== null ? { planLabel: planName(plan) } : {}),
    ...(amounts.length > 0 ? { balances: [{ id: "credits", label: "Credits", remaining: amounts.reduce((sum, amount) => sum + amount, 0), unit: "usd" as const }] } : {}),
  };
}

/** Whether this harness can read a provider's subscription usage. */
export const quotaSupported = (provider: string): boolean => provider in SOURCES;

/** The credential reference a provider's profile names, else its fallbacks. */
function keyRefs(ctx: Context, _provider: string, source: QuotaSource): string[] {
  const descriptor = ctx.settings.describe({ redactSecrets: true }).find((candidate) => String(candidate.ns) === source.profile.ns);
  let profile = descriptor?.value as { apiKeyEnv?: unknown } | undefined;
  for (const key of source.profile.path) profile = (profile as Record<string, unknown> | undefined)?.[key] as { apiKeyEnv?: unknown } | undefined;
  const named = typeof profile?.apiKeyEnv === "string" && profile.apiKeyEnv !== "" ? [profile.apiKeyEnv] : [];
  return [...named, ...source.fallbackRefs.filter((ref) => !named.includes(ref))];
}

/** The key dsh stores for a provider whose usage this harness reads. */
export async function providerKey(ctx: Context, provider: string): Promise<string | undefined> {
  const source = SOURCES[provider];
  if (source === undefined) return undefined;
  for (const ref of keyRefs(ctx, provider, source)) {
    const key = (await ctx.credentials.resolve(credentialRef(ref)).catch(() => undefined))?.value;
    if (key) return key;
  }
  return undefined;
}

/** Reads one provider's subscription usage with the key dsh stores for it. */
export async function fetchQuota(ctx: Context, provider: string): Promise<QuotaReading> {
  const observedAt = new Date().toISOString();
  const source = SOURCES[provider];
  if (source === undefined) return { provider, observedAt, result: { status: "error", message: `paseo-harness cannot read ${provider}'s usage` } };
  const key = await providerKey(ctx, provider);
  if (!key) return { provider, observedAt, result: { status: "not-configured" } };
  try {
    return { provider, observedAt, result: await source.read(key, AbortSignal.timeout(TIMEOUT_MS)) };
  } catch (error) {
    return { provider, observedAt, result: { status: "error", message: error instanceof Error ? error.message : String(error) } };
  }
}
