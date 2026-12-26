import type { Context } from "@deepseek-ai/cordis";
import { credentialRef } from "@deepseek-ai/dsh-credentials";
import type { QuotaReading, QuotaWindowState } from "../../provider/server/protocol.js";
import { activePlan, KEY_REFS, planMonthlyCredits, planName, rememberPlan } from "./commandcode-catalog.js";
import { KEY_REFS as FIREWORKS_NEXUS_KEY_REFS, parseNexusPlans } from "./fireworks-nexus-catalog.js";
import { proxyRouteHeaders } from "./provider-proxy.js";
import {
  KEY_REFS as VERCEL_TOKEN_PASS_KEY_REFS,
  ORIGIN as VERCEL_AI_GATEWAY_ORIGIN,
  ROUTE as VERCEL_TOKEN_PASS_ROUTE,
} from "./vercel-token-pass-catalog.js";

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
  explabs: {
    profile: { ns: "llm-explabs", path: [] },
    fallbackRefs: ["EXPLABS_API_KEY"],
    async read(key, signal) {
      const response = await fetch("https://api.experientiallabs.ai/api/v1/credits", {
        headers: { authorization: `Bearer ${key}`, accept: "application/json", "user-agent": USER_AGENT, ...proxyRouteHeaders("explabs") },
        signal,
      });
      const text = await response.text();
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        body = undefined;
      }
      if (response.status === 401 || response.status === 403)
        return { status: "rejected", httpStatus: response.status, message: errorMessageOf(body) ?? `Experiential Labs answered ${response.status}` };
      if (!response.ok) return { status: "error", message: errorMessageOf(body) ?? `Experiential Labs answered ${response.status}` };
      return { status: "available", ...explabsUsage(body) };
    },
  },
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
  mistral: mistralSource("mistral", "api"),
  "mistral-vibe": mistralSource("mistral-vibe", "vibe"),
  "fireworks-nexus": fireworksNexusSource(),
  "vercel-token-pass": vercelTokenPassSource(),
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

type MistralScope = "vibe" | "api";

const NEXUS_GATEWAY = "https://api.fireworks.ai";
const NEXUS_PLAN_LABELS: Record<string, string> = { PRO: "Pro", TEAMS: "Team", ENTERPRISE: "Enterprise" };

/**
 * Fireworks Nexus's monthly and 5-hour plan usage (ADR 54). The reading keeps the key in dsh's
 * credential store and asks the gateway for the key's account and user, its plan usage, and its
 * plan tier. An active overage lets requests continue past the plan limits, so a reached 100% is
 * not marked as limiting while overage is on.
 */
function fireworksNexusSource(): QuotaSource {
  const route = "fireworks-nexus";
  return {
    profile: { ns: "llm-fireworks-nexus", path: [] },
    fallbackRefs: FIREWORKS_NEXUS_KEY_REFS,
    async read(key, signal) {
      const headers = { authorization: `Bearer ${key}`, accept: "application/json", "user-agent": USER_AGENT, ...proxyRouteHeaders(route) };
      const get = async (path: string): Promise<{ status: number; body: unknown; headers: Headers }> => {
        const response = await fetch(`${NEXUS_GATEWAY}${path}`, { headers, signal });
        const text = await response.text();
        let body: unknown;
        try {
          body = JSON.parse(text);
        } catch {
          body = undefined;
        }
        return { status: response.status, body, headers: response.headers };
      };
      const verify = await get("/verifyApiKey");
      if (verify.status === 401 || verify.status === 403)
        return { status: "rejected", httpStatus: verify.status, message: errorMessageOf(verify.body) ?? `Fireworks Nexus answered ${verify.status}` };
      if (verify.status !== 200) return { status: "error", message: errorMessageOf(verify.body) ?? `Fireworks Nexus answered ${verify.status}` };
      const account = (verify.headers.get("x-fireworks-account-id") ?? "").trim().replace(/^accounts\//u, "");
      if (account === "") return { status: "error", message: "Fireworks Nexus answered without an account id" };
      const email = (verify.headers.get("x-fireworks-developer-email") ?? "").trim();
      let userId: string | undefined;
      if (email !== "") {
        const query = new URLSearchParams({ filter: `email="${email}"`, pageSize: "2" });
        const users = await get(`/v1/accounts/${encodeURIComponent(account)}/users?${query.toString()}`);
        if (users.status === 401 || users.status === 403)
          return { status: "rejected", httpStatus: users.status, message: errorMessageOf(users.body) ?? `Fireworks Nexus answered ${users.status}` };
        if (users.status !== 200) return { status: "error", message: errorMessageOf(users.body) ?? `Fireworks Nexus answered ${users.status}` };
        const list = (users.body as { users?: unknown } | undefined)?.users;
        const user = Array.isArray(list)
          ? list.find((entry): entry is { name: string } => entry !== null && typeof entry === "object" && typeof (entry as { name?: unknown }).name === "string")
          : undefined;
        userId = user === undefined ? undefined : /^accounts\/[^/\s]+\/users\/([^/\s]+)$/u.exec(user.name)?.[1];
      }
      if (userId === undefined) return { status: "error", message: "Fireworks Nexus could not find the user for this API key" };
      const [usage, plans] = await Promise.all([
        get(`/v1/accounts/${encodeURIComponent(account)}/users/${encodeURIComponent(userId)}/nexusPlanUsage`),
        get(`/v1/accounts/${encodeURIComponent(account)}/nexusPlans?pageSize=10`),
      ]);
      if (usage.status === 401 || usage.status === 403)
        return { status: "rejected", httpStatus: usage.status, message: errorMessageOf(usage.body) ?? `Fireworks Nexus answered ${usage.status}` };
      if (usage.status !== 200) return { status: "error", message: errorMessageOf(usage.body) ?? `Fireworks Nexus answered ${usage.status}` };
      return { status: "available", ...fireworksNexusUsage(usage.body, plans.status === 200 ? plans.body : undefined) };
    },
  };
}

/** Fireworks Nexus's plan usage answer as the monthly and 5-hour windows, with the plan tier. */
export function fireworksNexusUsage(usageBody: unknown, plansBody?: unknown): { windows: QuotaWindowState[]; planLabel?: string } {
  const root = (unwrap(usageBody) ?? {}) as Record<string, unknown>;
  const overageActive = root.overageStatus === "OVERAGE_STATUS_ACTIVE";
  const windows: QuotaWindowState[] = [];
  const add = (id: string, label: string, shortLabel: string, counter: unknown, extra: { durationSeconds?: number } = {}): void => {
    const value = (counter ?? {}) as Record<string, unknown>;
    const raw = typeof value.usedPercent === "number" && Number.isFinite(value.usedPercent) ? value.usedPercent : undefined;
    if (raw === undefined) return;
    const resetsAt = resetIso(value.endTime);
    windows.push({
      id,
      label,
      shortLabel,
      usedPct: Math.max(0, Math.min(100, raw)),
      limited: raw >= 100 && !overageActive,
      ...(resetsAt ? { resetsAt } : {}),
      ...(extra.durationSeconds !== undefined ? { durationSeconds: extra.durationSeconds } : {}),
    });
  };
  add("monthly", "Monthly limit", "mo", root.monthly);
  add("rolling", "5-hour limit", "5h", root.rollingWindow, { durationSeconds: 5 * 3600 });
  let planLabel: string | undefined;
  if (plansBody !== undefined) {
    try {
      const plan = parseNexusPlans(plansBody);
      if (plan.tier !== "") planLabel = NEXUS_PLAN_LABELS[plan.tier] ?? `${plan.tier.charAt(0)}${plan.tier.slice(1).toLowerCase()}`;
    } catch {
      // The plan label is optional; the windows still stand.
    }
  }
  return { windows, ...(planLabel === undefined ? {} : { planLabel }) };
}

/** Vercel Token Pass's monthly allowance and 5-hour window, read from AI Gateway's credits API (ADR 60). */
function vercelTokenPassSource(): QuotaSource {
  return {
    profile: { ns: "llm-vercel-token-pass", path: [] },
    fallbackRefs: VERCEL_TOKEN_PASS_KEY_REFS,
    async read(key, signal) {
      const response = await fetch(`${VERCEL_AI_GATEWAY_ORIGIN}/v1/credits`, {
        headers: { authorization: `Bearer ${key}`, accept: "application/json", "user-agent": USER_AGENT, ...proxyRouteHeaders(VERCEL_TOKEN_PASS_ROUTE) },
        signal,
      });
      const text = await response.text();
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        body = undefined;
      }
      if (response.status === 401 || response.status === 403)
        return { status: "rejected", httpStatus: response.status, message: errorMessageOf(body) ?? `Vercel AI Gateway answered ${response.status}` };
      if (!response.ok) return { status: "error", message: errorMessageOf(body) ?? `Vercel AI Gateway answered ${response.status}` };
      return { status: "available", ...vercelTokenPassUsage(body) };
    },
  };
}

const tokenPassNum = (value: unknown): number | undefined => {
  const number = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN;
  return Number.isFinite(number) ? number : undefined;
};

/**
 * Vercel AI Gateway's `/v1/credits` answer as Token Pass usage (ADR 60). Token Pass has a monthly
 * allowance, and on Token Pass ($5) a fixed 5-hour window capped at 20% of it. The API's
 * `token_pass.granted` is optional; when it is absent, the documented 20% window limit recovers
 * the monthly allowance. Without a readable percentage, the remaining pass credit is shown as USD.
 */
export function vercelTokenPassUsage(body: unknown): {
  windows: QuotaWindowState[];
  balances?: Array<{ id: string; label: string; remaining: number; unit: "usd" }>;
} {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Vercel AI Gateway answered without a credits object");
  const root = body as Record<string, unknown>;
  const rawPass = root.token_pass;
  const pass = rawPass && typeof rawPass === "object" && !Array.isArray(rawPass) ? (rawPass as Record<string, unknown>) : undefined;
  const balance = tokenPassNum(root.balance);
  if (pass === undefined && balance === undefined) throw new Error("Vercel AI Gateway answered without Token Pass or AI Gateway credits");
  const windows: QuotaWindowState[] = [];
  const remaining = pass === undefined ? undefined : tokenPassNum(pass.remaining);
  const granted = pass === undefined ? undefined : tokenPassNum(pass.granted);
  const rawWindow = pass?.window;
  const window = rawWindow && typeof rawWindow === "object" && !Array.isArray(rawWindow) ? (rawWindow as Record<string, unknown>) : undefined;
  const windowLimit = tokenPassNum(window?.limit);
  const windowUsed = tokenPassNum(window?.used) ?? 0;
  const monthlyGrant = granted !== undefined && granted > 0 ? granted : windowLimit !== undefined && windowLimit > 0 ? windowLimit * 5 : undefined;
  if (monthlyGrant !== undefined && remaining !== undefined) {
    const resetsAt = resetIso(pass?.resets_at);
    windows.push({
      id: "monthly",
      label: "Monthly limit",
      shortLabel: "mo",
      usedPct: Math.max(0, Math.min(100, ((monthlyGrant - remaining) / monthlyGrant) * 100)),
      limited: remaining <= 0,
      summary: true,
      ...(resetsAt ? { resetsAt } : {}),
    });
  }
  if (window !== undefined && windowLimit !== undefined && windowLimit > 0) {
    const resetsAt = resetIso(window.resets_at);
    windows.push({
      id: "rolling",
      label: "5-hour limit",
      shortLabel: "5h",
      usedPct: Math.max(0, Math.min(100, (windowUsed / windowLimit) * 100)),
      limited: windowUsed >= windowLimit,
      ...(resetsAt ? { resetsAt } : {}),
      durationSeconds: 5 * 3600,
    });
  }
  if (windows.length === 0 && remaining !== undefined)
    return { windows, balances: [{ id: "token-pass", label: "Token Pass credit", remaining: Math.max(0, remaining), unit: "usd" }] };
  if (windows.length === 0 && balance !== undefined)
    return { windows, balances: [{ id: "credits", label: "AI Gateway credits", remaining: Math.max(0, balance), unit: "usd" }] };
  return { windows };
}

const MISTRAL_BUDGET_URL = "https://api.mistral.ai/v1/billing/budget";
const MISTRAL_SUBSCRIPTION_URL = "https://api.mistral.ai/v1/billing/subscription";
const MISTRAL_PLAN_LABELS: Record<string, string> = { FREE: "Free", INDIVIDUAL: "Pro", EDU: "Student", TEAM: "Team" };

/** One Mistral route's monthly budget, read with the key its profile stores for it. */
function mistralSource(route: string, scope: MistralScope): QuotaSource {
  return {
    profile: scope === "vibe" ? { ns: "llm-mistral-vibe", path: [] } : { ns: "llm-pi-ai", path: ["providers", "mistral"] },
    fallbackRefs: scope === "vibe" ? ["MISTRAL_VIBE_API_KEY"] : ["MISTRAL_API_KEY"],
    async read(key, signal) {
      const label = scope === "vibe" ? "Mistral Vibe" : "Mistral";
      const get = async (url: string): Promise<{ status: number; body: unknown }> => {
        const response = await fetch(url, {
          headers: { authorization: `Bearer ${key}`, accept: "application/json", "user-agent": USER_AGENT, ...proxyRouteHeaders(route) },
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
      const [budget, subscription] = await Promise.all([get(MISTRAL_BUDGET_URL), get(MISTRAL_SUBSCRIPTION_URL).catch(() => undefined)]);
      if (budget.status === 401 || budget.status === 403)
        return { status: "rejected", httpStatus: budget.status, message: errorMessageOf(budget.body) ?? `${label} answered ${budget.status}` };
      if (budget.status !== 200) return { status: "error", message: errorMessageOf(budget.body) ?? `${label} answered ${budget.status}` };
      if (!budget.body || typeof budget.body !== "object" || Array.isArray(budget.body))
        return { status: "error", message: `${label} answered without a budget object` };
      const subscriptionBody = subscription?.status === 200 ? subscription.body : undefined;
      return { status: "available", ...mistralUsage(budget.body, subscriptionBody, scope) };
    },
  };
}

/** How long each of Experiential Labs' token windows lasts, and its names. */
const EXPLABS_WINDOWS: Record<string, { label: string; short: string; seconds?: number }> = {
  "5h": { label: "5-hour", short: "5h", seconds: 5 * 3600 },
  day: { label: "daily", short: "day", seconds: 86400 },
  week: { label: "weekly", short: "wk", seconds: 7 * 86400 },
  month: { label: "monthly", short: "mo" },
};

const TIER_LABELS: Record<string, string> = { free: "Free", pro: "Pro", max: "Max", ultra: "Ultra" };

/** One counter of Experiential Labs' usage as a window: used against a limit, in credits or tokens. */
function explabsWindow(
  id: string,
  label: string,
  shortLabel: string,
  counter: unknown,
  extra: { durationSeconds?: number; summary?: boolean; reference?: boolean },
): QuotaWindowState[] {
  const value = (counter ?? {}) as Record<string, unknown>;
  const used = Number(value.used_credits ?? value.used_tokens ?? value.used ?? Number.NaN);
  const limit = Number(value.limit_credits ?? value.limit_tokens ?? value.limit ?? Number.NaN);
  const remaining = Number(value.remaining_credits ?? value.remaining_tokens ?? value.remaining ?? Number.NaN);
  if (!Number.isFinite(limit) || limit <= 0) return [];
  const spent = Number.isFinite(used) ? used : Number.isFinite(remaining) ? limit - remaining : 0;
  const resetsAt = resetIso(value.resets_at);
  return [
    {
      id,
      label,
      shortLabel,
      usedPct: Math.max(0, Math.min(100, (spent / limit) * 100)),
      // A reference counter tracks usage without refusing requests (Experiential Labs' billing cycle).
      limited: extra.reference === true ? false : Number.isFinite(remaining) ? remaining <= 0 : spent >= limit,
      ...(resetsAt ? { resetsAt } : {}),
      ...(extra.durationSeconds !== undefined ? { durationSeconds: extra.durationSeconds } : {}),
      ...(extra.summary !== undefined ? { summary: extra.summary } : {}),
    },
  ];
}

/**
 * Experiential Labs' `/api/v1/credits` as usage (ADR 27): the plan, the credit balance, the daily
 * and billing-cycle allowances, the free models' daily window, and each included model's token
 * windows, which only the detailed view shows.
 */
export function explabsUsage(body: unknown): { windows: QuotaWindowState[]; planLabel?: string; balances?: Array<{ id: string; label: string; remaining: number; unit: "usd" }> } {
  const data = (unwrap(body) ?? {}) as Record<string, unknown>;
  const credits = Number(data.total_credits ?? Number.NaN);
  const usage = Number(data.total_usage ?? Number.NaN);
  const plan = (data.plan ?? undefined) as Record<string, unknown> | undefined;
  const tier = typeof plan?.tier === "string" ? plan.tier : undefined;
  const allowance = (plan?.allowance ?? {}) as Record<string, unknown>;
  const windows = [
    ...explabsWindow("today", "Today's allowance", "day", allowance.today, { durationSeconds: 86400 }),
    // The API says billing_cycle is reference only; the daily allowance and credit balance are what it enforces.
    ...explabsWindow("cycle", "Billing cycle allowance (reference)", "cycle", allowance.billing_cycle, { reference: true }),
    ...explabsWindow("free-today", "Free models today", "free", (plan?.free_core as Record<string, unknown> | undefined)?.today, { durationSeconds: 86400 }),
  ];
  for (const model of ((plan?.included_models as Array<Record<string, unknown>> | undefined) ?? [])) {
    const slug = typeof model.slug === "string" ? model.slug : undefined;
    if (slug === undefined) continue;
    const name = typeof model.name === "string" && model.name !== "" ? model.name : slug;
    for (const window of ((model.windows as Array<Record<string, unknown>> | undefined) ?? [])) {
      const kind = typeof window.window === "string" ? window.window : "";
      const known = EXPLABS_WINDOWS[kind] ?? { label: kind, short: kind };
      windows.push(...explabsWindow(`model:${slug}:${kind}`, `${name}: ${known.label} tokens`, `${known.short}`, window, { ...(known.seconds !== undefined ? { durationSeconds: known.seconds } : {}), summary: false }));
    }
  }
  return {
    windows,
    ...(tier ? { planLabel: TIER_LABELS[tier] ?? tier.charAt(0).toUpperCase() + tier.slice(1) } : {}),
    ...(Number.isFinite(credits) ? { balances: [{ id: "credits", label: "Credits", remaining: Math.max(0, credits - (Number.isFinite(usage) ? usage : 0)), unit: "usd" as const }] } : {}),
  };
}

const unwrap = (body: unknown): unknown => (body && typeof body === "object" && "data" in body && (body as { data?: unknown }).data && typeof (body as { data?: unknown }).data === "object" ? (body as { data: unknown }).data : body);

function errorMessageOf(body: unknown): string | undefined {
  const error = (body as { error?: unknown } | undefined)?.error;
  if (typeof error === "string") return error;
  const message = (error as { message?: unknown } | undefined)?.message ?? (body as { message?: unknown } | undefined)?.message;
  if (typeof message === "string") return message;
  const detail = (body as { detail?: unknown } | undefined)?.detail;
  return typeof detail === "string" ? detail : undefined;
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
  const windows: QuotaWindowState[] = meters.flatMap(({ key, ...meter }) => {
    const value = limits[key];
    const used = Number(value?.used ?? 0);
    const cap = Number(value?.cap ?? 0);
    if (!value || (!(used > 0) && !(cap > 0))) return [];
    const usedPct = cap > 0 ? Math.max(0, Math.min(100, (used / cap) * 100)) : 100;
    const resetsAt = resetIso(value.resetAt);
    return [{ ...meter, usedPct, limited: cap > 0 && used >= cap, ...(resetsAt ? { resetsAt } : {}) }];
  });
  const credits = (root.credits ?? inner?.credits ?? inner) as Record<string, unknown> | undefined;
  const creditAmount = (key: string): number | undefined => {
    const amount = Number(credits?.[key] ?? Number.NaN);
    return Number.isFinite(amount) ? Math.max(0, amount) : undefined;
  };
  const monthlyRemaining = creditAmount("monthlyCredits");
  const purchasedRemaining = creditAmount("purchasedCredits");
  const freeRemaining = creditAmount("freeCredits");
  const amounts = [monthlyRemaining, purchasedRemaining, freeRemaining].filter((amount): amount is number => amount !== undefined);
  const plan = subscriptionBody === undefined ? null : activePlan(subscriptionBody);
  const monthlyAllowance = plan === null ? undefined : planMonthlyCredits(plan);
  if (monthlyAllowance !== undefined && monthlyRemaining !== undefined) {
    // Command Code's CLI computes the monthly percentage against the plan's monthly credit
    // allowance, adding purchased and free credits to both the pool and the remainder (ADR 44).
    const extra = (purchasedRemaining ?? 0) + (freeRemaining ?? 0);
    const totalRemaining = monthlyRemaining + extra;
    const totalPool = Math.max(monthlyAllowance, monthlyRemaining) + extra;
    const usedPct = totalPool > 0 ? Math.max(0, Math.min(100, ((totalPool - totalRemaining) / totalPool) * 100)) : 0;
    const subscription = subscriptionData(subscriptionBody);
    const resetsAt = resetIso(subscription?.currentPeriodEnd);
    windows.push({
      id: "monthly",
      label: "Monthly limit",
      shortLabel: "mo",
      usedPct,
      limited: totalRemaining <= 0,
      ...(resetsAt ? { resetsAt } : {}),
    });
  }
  return {
    windows,
    ...(plan !== null ? { planLabel: planName(plan) } : {}),
    ...(amounts.length > 0 ? { balances: [{ id: "credits", label: "Credits", remaining: amounts.reduce((sum, amount) => sum + amount, 0), unit: "usd" as const }] } : {}),
  };
}

/** The subscription object, whether or not Command Code wraps it in `data`. */
function subscriptionData(body: unknown): Record<string, unknown> | undefined {
  if (!body || typeof body !== "object" || Array.isArray(body)) return undefined;
  const record = body as Record<string, unknown>;
  const data = record.data;
  return data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : record;
}

const mistralNum = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

function mistralPercent(listed: unknown, used: unknown, limit: number | undefined): number | undefined {
  const percent = mistralNum(listed);
  if (percent !== undefined) return percent;
  const spent = mistralNum(used);
  return spent !== undefined && limit !== undefined && limit > 0 ? (spent / limit) * 100 : undefined;
}

function mistralWindow(name: string, percent: number, resetsAt: string | undefined, payg: boolean, scopeLabel: string): QuotaWindowState {
  const period = name === "day" ? "daily" : name === "week" ? "weekly" : name === "month" ? "monthly" : name;
  const shortLabel = name === "day" ? "day" : name === "week" ? "wk" : name === "month" ? "mo" : name;
  const durationSeconds = name === "day" ? 86400 : name === "week" ? 7 * 86400 : undefined;
  return {
    id: name,
    label: `${scopeLabel} ${period} budget`,
    shortLabel,
    usedPct: Math.max(0, Math.min(100, percent)),
    // Pay-as-you-go bills what goes past the budget instead of stopping requests.
    limited: percent >= 100 && !payg,
    ...(resetsAt ? { resetsAt } : {}),
    ...(durationSeconds !== undefined ? { durationSeconds } : {}),
  };
}

/** A Mistral subscription's plan label, as Vibe titles its plans. */
function mistralPlanLabel(body: unknown): string | undefined {
  if (!body || typeof body !== "object" || Array.isArray(body)) return undefined;
  const record = body as Record<string, unknown>;
  if (record.enterprise === true) return "Enterprise";
  const raw = typeof record.plan_name === "string" ? record.plan_name.trim() : "";
  if (raw === "") return undefined;
  const name = raw.toUpperCase();
  return MISTRAL_PLAN_LABELS[name] ?? `${name.charAt(0)}${name.slice(1).toLowerCase()}`;
}

/**
 * Mistral's `/v1/billing/budget` as one route's usage (ADR 41): the `api_budget` for the built-in
 * `mistral` route, or the `vibe_budget` for the `mistral-vibe` route, with its monthly windows
 * and reset times. `usage_percentage` is already a percentage (2.01 means 2.01%).
 */
export function mistralUsage(
  budgetBody: unknown,
  subscriptionBody: unknown,
  scope: MistralScope,
): { windows: QuotaWindowState[]; planLabel?: string } {
  const root = (budgetBody ?? {}) as Record<string, unknown>;
  const raw = scope === "vibe" ? root.vibe_budget : (root.api_budget ?? root);
  const planLabel = mistralPlanLabel(subscriptionBody);
  const windows: QuotaWindowState[] = [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { windows, ...(planLabel ? { planLabel } : {}) };
  const detail = raw as Record<string, unknown>;
  const subscription = (subscriptionBody && typeof subscriptionBody === "object" && !Array.isArray(subscriptionBody) ? subscriptionBody : {}) as Record<string, unknown>;
  const payg =
    typeof detail.payg_enabled === "boolean"
      ? detail.payg_enabled
      : scope === "vibe"
        ? subscription.vibe_payg_enabled === true
        : subscription.payg_enabled === true;
  const scopeLabel = scope === "vibe" ? "Vibe" : "API";
  const entries = Array.isArray(detail.windows) ? detail.windows : [];
  const parsed: QuotaWindowState[] = [];
  for (const rawEntry of entries) {
    if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) continue;
    const entry = rawEntry as Record<string, unknown>;
    const name = typeof entry.name === "string" && entry.name.trim() !== "" ? entry.name.trim() : "month";
    const amount = mistralNum(entry.amount);
    if (amount !== undefined && amount <= 0) continue;
    const percent = mistralPercent(entry.usage_percentage, entry.used, amount);
    if (percent === undefined) continue;
    parsed.push(mistralWindow(name, percent, resetIso(entry.resets_at ?? detail.reset_at), payg, scopeLabel));
  }
  if (parsed.length > 0) windows.push(...parsed);
  else {
    const initial = mistralNum(detail.initial_budget);
    const percent = mistralPercent(detail.usage_percentage, detail.used, initial);
    if (initial !== undefined && initial > 0 && percent !== undefined) windows.push(mistralWindow("month", percent, resetIso(detail.reset_at), payg, scopeLabel));
  }
  return { windows, ...(planLabel ? { planLabel } : {}) };
}

/** Whether this harness can read a provider's subscription usage. */
export const quotaSupported = (provider: string): boolean => provider in SOURCES;

/** The credential reference a provider's profile names, else its fallbacks. */
function keyRefs(ctx: Context, ns: string, path: readonly string[], fallbackRefs: readonly string[]): string[] {
  const descriptor = ctx.settings.describe({ redactSecrets: true }).find((candidate) => String(candidate.ns) === ns);
  let profile = descriptor?.value as { apiKeyEnv?: unknown } | undefined;
  for (const key of path) profile = (profile as Record<string, unknown> | undefined)?.[key] as { apiKeyEnv?: unknown } | undefined;
  const named = typeof profile?.apiKeyEnv === "string" && profile.apiKeyEnv !== "" ? [profile.apiKeyEnv] : [];
  return [...named, ...fallbackRefs.filter((ref) => !named.includes(ref))];
}

/** The key dsh stores for a provider profile, trying its named reference and fallbacks. */
export async function profileKey(ctx: Context, ns: string, path: readonly string[], fallbackRefs: readonly string[]): Promise<string | undefined> {
  for (const ref of keyRefs(ctx, ns, path, fallbackRefs)) {
    const key = (await ctx.credentials.resolve(credentialRef(ref)).catch(() => undefined))?.value;
    if (key) return key;
  }
  return undefined;
}

/** The key dsh stores for a provider whose usage this harness reads. */
export async function providerKey(ctx: Context, provider: string): Promise<string | undefined> {
  const source = SOURCES[provider];
  if (source === undefined) return undefined;
  return profileKey(ctx, source.profile.ns, source.profile.path, source.fallbackRefs);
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
