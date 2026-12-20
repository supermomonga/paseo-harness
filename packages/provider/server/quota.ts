import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { UsageReport, UsageSourceRegistration } from "@getpaseo/plugin/server/usage";
import { PROVIDER_ID, type QuotaReading } from "./protocol.js";
import { z } from "zod";
import { intervalMinutes, QUOTA_PROVIDERS, quotaListRpc, quotaRefreshRpc, quotaSettings } from "../shared/quota.js";
import { runAdminAction } from "./admin.js";
import { errorMessage } from "./errors.js";
import { usageScopeMatchesProvider, type UsageTargets } from "./usage-target.js";

const TICK_MS = 60_000;
const FIRST_TICK_MS = 5_000;

/**
 * The latest subscription-usage reading of each provider (ADR 18). Readings come from the poller
 * and from sessions, which read usage after each response from the provider.
 */
export class QuotaStore {
  private readonly readings = new Map<string, QuotaReading>();
  private readonly listeners = new Set<() => void>();

  get(provider: string): QuotaReading | undefined {
    return this.readings.get(provider);
  }

  /** Keeps the newer of the stored reading and this one. */
  update(reading: QuotaReading): void {
    const current = this.readings.get(reading.provider);
    if (current && Date.parse(current.observedAt) > Date.parse(reading.observedAt)) return;
    this.readings.set(reading.provider, reading);
    for (const listener of this.listeners) listener();
  }

  /** Every provider's latest reading. */
  all(): QuotaReading[] {
    return [...this.readings.values()];
  }

  /** Called after each stored reading, such as for Model Routers (ADR 35). */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** When the provider was last read, in milliseconds, or 0. */
  readAt(provider: string): number {
    const reading = this.readings.get(provider);
    return reading ? Date.parse(reading.observedAt) || 0 : 0;
  }
}

/** Whether a provider is due for a poll: its interval has passed since the last reading. */
export const pollDue = (now: number, lastReadAt: number, minutes: number): boolean => now - lastReadAt >= minutes * 60_000;

/** A reading as Paseo's usage display shows it. */
export function usageReport(reading: QuotaReading): UsageReport {
  switch (reading.result.status) {
    case "available":
      return {
        status: "available",
        observedAt: reading.observedAt,
        ...(reading.result.planLabel ? { planLabel: reading.result.planLabel } : {}),
        ...(reading.result.balances
          ? { balances: reading.result.balances.map((balance) => ({ id: balance.id, label: balance.label, remaining: balance.remaining, unit: balance.unit })) }
          : {}),
        windows: reading.result.windows.map((window) => ({
          id: window.id,
          label: window.label,
          shortLabel: window.shortLabel,
          summary: window.summary ?? window.id !== "monthly",
          usedPct: window.usedPct,
          remainingPct: 100 - window.usedPct,
          resetsAt: window.resetsAt ?? null,
          ...(window.durationSeconds !== undefined ? { durationSeconds: window.durationSeconds } : {}),
          tone: window.limited || window.usedPct >= 100 ? "danger" : window.usedPct >= 80 ? "warning" : "ok",
        })),
      };
    case "not-configured":
      return { status: "unavailable", problem: { kind: "no_quota", detail: "No API key is configured for this provider." } };
    case "rejected":
      return { status: "unavailable", problem: { kind: "rejected", status: reading.result.httpStatus, refreshedBy: "Update the key on the plugin's Models tab" } };
    case "error":
      return { status: "error", error: reading.result.message };
  }
}

/**
 * Polls each provider when its interval has passed since the last reading (from a poll or a
 * session), serves the readings to Paseo's usage display and the Models tab, and reads one on
 * request.
 */
export function registerQuota(server: PluginServerContext, store: QuotaStore, environment: NodeJS.ProcessEnv, log: (message: string) => void, targets?: UsageTargets): () => void {
  const settings = server.registerSettings(quotaSettings);
  let intervals: Record<string, number> = {};
  const inFlight = new Map<string, Promise<QuotaReading>>();

  const refreshIntervals = async () => {
    const state = await settings.read().catch(() => undefined);
    if (state?.status === "ready") intervals = state.values.intervals;
  };
  const stopSettings = settings.subscribe((state) => {
    if (state.status === "ready") intervals = state.values.intervals;
  });

  const read = (provider: string): Promise<QuotaReading> => {
    const running = inFlight.get(provider);
    if (running) return running;
    const next = runAdminAction({ kind: "quota.fetch", provider }, environment)
      .then((reading) => {
        store.update(reading);
        return reading;
      })
      .catch((error: unknown) => {
        const reading: QuotaReading = { provider, observedAt: new Date().toISOString(), result: { status: "error", message: errorMessage(error) } };
        store.update(reading);
        return reading;
      })
      .finally(() => inFlight.delete(provider));
    inFlight.set(provider, next);
    return next;
  };

  const tick = async () => {
    await refreshIntervals();
    const now = Date.now();
    for (const provider of Object.keys(QUOTA_PROVIDERS))
      if (pollDue(now, store.readAt(provider), intervalMinutes(intervals, provider)))
        void read(provider).then((reading) => {
          if (reading.result.status === "error") log(`Reading ${provider}'s usage failed: ${reading.result.message}`);
        });
  };
  const first = setTimeout(() => void tick(), FIRST_TICK_MS);
  const timer = setInterval(() => void tick(), TICK_MS);

  server.handle(quotaListRpc, async () => {
    await refreshIntervals();
    return {
      providers: Object.keys(QUOTA_PROVIDERS).map((provider) => {
        const reading = store.get(provider);
        const minutes = intervalMinutes(intervals, provider);
        return {
          provider,
          intervalMinutes: minutes,
          ...(reading ? { reading, nextPollAt: new Date(store.readAt(provider) + minutes * 60_000).toISOString() } : {}),
        };
      }),
    };
  });
  server.handle(quotaRefreshRpc, ({ provider }) => {
    if (!(provider in QUOTA_PROVIDERS)) throw new Error(`paseo-harness cannot read ${provider}'s usage`);
    return read(provider);
  });

  for (const [provider, { label }] of Object.entries(QUOTA_PROVIDERS)) server.registerUsageSource(usageSource(provider, label, store, read, targets));

  return () => {
    clearTimeout(first);
    clearInterval(timer);
    stopSettings();
  };
}

function usageSource(provider: string, label: string, store: QuotaStore, read: (provider: string) => Promise<QuotaReading>, targets?: UsageTargets): UsageSourceRegistration {
  return {
    id: `quota-${provider}`,
    label,
    providers: [PROVIDER_ID],
    input: z.object({}),
    async discover(scope) {
      if (!usageScopeMatchesProvider(scope, provider, targets)) return [];
      const reading = store.get(provider) ?? (await read(provider));
      return reading.result.status === "not-configured"
        ? []
        : [{ key: provider, label: `${label} subscription`, harness: "Paseo Harness", provider: PROVIDER_ID, input: {} }];
    },
    async fetch() {
      return usageReport(store.get(provider) ?? (await read(provider)));
    },
  };
}
