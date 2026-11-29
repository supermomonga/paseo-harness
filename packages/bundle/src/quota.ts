import type { Context } from "@deepseek-ai/cordis";
import { credentialRef } from "@deepseek-ai/dsh-credentials";
import type { QuotaReading, QuotaWindowState } from "@supermomonga/paseo-harness-protocol";

/**
 * Subscription usage of model providers that publish it, read inside dsh so the key stays in dsh's
 * credential store (ADR 18). dsh and pi-ai have no such interface, and OpenCode Go's responses
 * carry no rate-limit headers, so each provider's usage endpoint is asked directly.
 */

const TIMEOUT_MS = 15_000;
const USER_AGENT = "paseo-harness";

interface QuotaSource {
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
    fallbackRefs: ["OPENCODE_API_KEY"],
    async read(key, signal) {
      const response = await fetch("https://opencode.ai/inference/go/v1/usage", {
        headers: { authorization: `Bearer ${key}`, accept: "application/json", "user-agent": USER_AGENT },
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
};

/** Whether this harness can read a provider's subscription usage. */
export const quotaSupported = (provider: string): boolean => provider in SOURCES;

/** The credential reference a provider's profile names, else its fallbacks. */
function keyRefs(ctx: Context, provider: string, source: QuotaSource): string[] {
  const descriptor = ctx.settings.describe({ redactSecrets: true }).find((candidate) => String(candidate.ns) === "llm-pi-ai");
  const profile = (descriptor?.value as { providers?: Record<string, { apiKeyEnv?: unknown }> } | undefined)?.providers?.[provider];
  const named = typeof profile?.apiKeyEnv === "string" && profile.apiKeyEnv !== "" ? [profile.apiKeyEnv] : [];
  return [...named, ...source.fallbackRefs.filter((ref) => !named.includes(ref))];
}

/** Reads one provider's subscription usage with the key dsh stores for it. */
export async function fetchQuota(ctx: Context, provider: string): Promise<QuotaReading> {
  const observedAt = new Date().toISOString();
  const source = SOURCES[provider];
  if (source === undefined) return { provider, observedAt, result: { status: "error", message: `paseo-harness cannot read ${provider}'s usage` } };
  let key: string | undefined;
  for (const ref of keyRefs(ctx, provider, source)) {
    key = (await ctx.credentials.resolve(credentialRef(ref)).catch(() => undefined))?.value;
    if (key) break;
  }
  if (!key) return { provider, observedAt, result: { status: "not-configured" } };
  try {
    return { provider, observedAt, result: await source.read(key, AbortSignal.timeout(TIMEOUT_MS)) };
  } catch (error) {
    return { provider, observedAt, result: { status: "error", message: error instanceof Error ? error.message : String(error) } };
  }
}
