import { PROVIDER_ID, DEEPSEEK_API_KEY_REF } from "./protocol.js";
import type { UsageReport, UsageSourceRegistration } from "@getpaseo/plugin/server/usage";
import { z } from "zod";
import { runAdminAction } from "./admin.js";
import { errorMessage, HarnessError } from "./errors.js";
import { usageScopeMatchesProvider, type UsageTargets } from "./usage-target.js";

const CACHE_MS = 5 * 60_000;

/**
 * The DeepSeek balance of the key in the Harness Home, on Paseo's usage screen. dsh reads the key
 * and asks DeepSeek's `/user/balance`; the plugin only sees the result.
 */
export function createUsageSource(environment: NodeJS.ProcessEnv = process.env, targets?: UsageTargets): UsageSourceRegistration {
  let cached: { at: number; report: UsageReport } | undefined;
  return {
    id: "deepseek-balance",
    label: "DeepSeek",
    icon: "icon.svg",
    providers: [PROVIDER_ID],
    input: z.object({}),
    async discover(scope) {
      if (!usageScopeMatchesProvider(scope, "deepseek-official", targets)) return [];
      try {
        const { deepseek } = await runAdminAction({ kind: "credentials.describe" }, environment);
        return deepseek.configured ? [{ key: "deepseek-api-key", label: "DeepSeek API key", harness: "Paseo Harness", provider: PROVIDER_ID, input: {} }] : [];
      } catch {
        return [];
      }
    },
    async fetch() {
      if (cached && Date.now() - cached.at < CACHE_MS) return cached.report;
      let report: UsageReport;
      try {
        const balance = await runAdminAction({ kind: "deepseek.balance" }, environment);
        report = {
          status: "available",
          planLabel: balance.available ? "Available" : "Insufficient balance",
          windows: [],
          balances: balance.balances
            .filter((entry) => entry.currency === "USD")
            .map((entry) => ({
              id: `balance-${entry.currency}`,
              label: "Balance",
              remaining: entry.total,
              unit: "usd" as const,
              tone: entry.total > 0 ? ("ok" as const) : ("danger" as const),
            })),
          details: balance.balances.map((entry) => ({
            id: `detail-${entry.currency}`,
            label: `Balance (${entry.currency})`,
            value: `${entry.total.toFixed(2)} ${entry.currency} (granted ${entry.granted.toFixed(2)}, topped up ${entry.toppedUp.toFixed(2)})`,
          })),
        };
      } catch (error) {
        const status = error instanceof HarnessError && /^HTTP_(\d+)$/u.exec(error.code)?.[1];
        report =
          status === "401" || status === "403"
            ? { status: "unavailable", problem: { kind: "rejected", status: Number(status), refreshedBy: `Update ${DEEPSEEK_API_KEY_REF} in the plugin settings` } }
            : { status: "error", error: errorMessage(error) };
      }
      cached = { at: Date.now(), report };
      return report;
    },
  };
}

/** Sakura AI Engine's Foundation Model Free Plan report for Paseo's usage screen. */
export function sakuraUsageReport(): UsageReport {
  return {
    status: "available",
    planLabel: "Free",
    windows: [],
    details: [{ id: "monthly-chat-requests", label: "Monthly chat requests", value: "3,000 included per month · check usage in Sakura's control panel" }],
  };
}

/**
 * Shows Sakura AI Engine's plan label and free monthly allowance in Paseo's usage screen. The
 * service reports no remaining request count, so no window is invented.
 */
export function createSakuraUsageSource(environment: NodeJS.ProcessEnv = process.env, targets?: UsageTargets): UsageSourceRegistration {
  return {
    id: "sakura-ai-engine-plan",
    label: "Sakura AI Engine",
    icon: "icon.svg",
    providers: [PROVIDER_ID],
    input: z.object({}),
    async discover(scope) {
      if (!usageScopeMatchesProvider(scope, "sakura-ai-engine", targets)) return [];
      try {
        const { sakura } = await runAdminAction({ kind: "credentials.describe" }, environment);
        return sakura.configured
          ? [{ key: "sakura-ai-engine-free", label: "Foundation Model Free Plan", harness: "Paseo Harness", provider: PROVIDER_ID, input: {} }]
          : [];
      } catch {
        return [];
      }
    },
    async fetch() {
      return sakuraUsageReport();
    },
  };
}
