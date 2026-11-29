import { defineRpc, defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * Model providers whose subscription usage paseo-harness reads (ADR 18), with how often it is
 * polled by default when no session refreshes it.
 */
export const QUOTA_PROVIDERS: Readonly<Record<string, { label: string; defaultIntervalMinutes: number }>> = {
  "opencode-go": { label: "OpenCode Go", defaultIntervalMinutes: 10 },
};

export const quotaSupported = (provider: string): boolean => Object.hasOwn(QUOTA_PROVIDERS, provider);

/** How often each provider's usage is polled, in minutes; absent means the provider's default. */
export const quotaSettings = defineSettings({
  id: "quota",
  scope: "host",
  version: 1,
  schema: z.object({ intervals: z.record(z.string(), z.number().int().min(1).max(1440)).default({}) }),
});

export const MIN_INTERVAL_MINUTES = 1;
export const MAX_INTERVAL_MINUTES = 1440;

export const intervalMinutes = (intervals: Readonly<Record<string, number>> | undefined, provider: string): number =>
  intervals?.[provider] ?? QUOTA_PROVIDERS[provider]?.defaultIntervalMinutes ?? 10;

const QuotaWindowSchema = z.object({
  id: z.string(),
  label: z.string(),
  shortLabel: z.string(),
  usedPct: z.number(),
  limited: z.boolean(),
  resetsAt: z.string().optional(),
  durationSeconds: z.number().optional(),
});

export const QuotaReadingSchema = z.object({
  provider: z.string(),
  observedAt: z.string(),
  result: z.discriminatedUnion("status", [
    z.object({ status: z.literal("available"), windows: z.array(QuotaWindowSchema) }),
    z.object({ status: z.literal("not-configured") }),
    z.object({ status: z.literal("rejected"), httpStatus: z.number(), message: z.string() }),
    z.object({ status: z.literal("error"), message: z.string() }),
  ]),
});

export type QuotaReadingView = z.infer<typeof QuotaReadingSchema>;
export type QuotaWindowView = z.infer<typeof QuotaWindowSchema>;

/** The latest reading of each provider, and when the next poll is due. */
export const quotaListRpc = defineRpc({
  name: "quota.list",
  input: z.object({}),
  output: z.object({
    providers: z.array(
      z.object({
        provider: z.string(),
        intervalMinutes: z.number(),
        reading: QuotaReadingSchema.optional(),
        /** When the poller reads it next, unless a session does first. */
        nextPollAt: z.string().optional(),
      }),
    ),
  }),
});

/** Reads one provider's usage now. */
export const quotaRefreshRpc = defineRpc({
  name: "quota.refresh",
  input: z.object({ provider: z.string() }),
  output: QuotaReadingSchema,
});

/** A short summary of a reading, such as "5h 12% · wk 30% · mo 41%". */
export function quotaSummary(reading: QuotaReadingView | undefined): string | undefined {
  if (reading === undefined) return undefined;
  switch (reading.result.status) {
    case "available":
      return reading.result.windows.map((window) => `${window.shortLabel} ${Math.round(window.usedPct)}%${window.limited ? " (limited)" : ""}`).join(" · ");
    case "not-configured":
      return "No API key to read usage with";
    case "rejected":
      return `Usage refused: ${reading.result.message}`;
    case "error":
      return `Usage unavailable: ${reading.result.message}`;
  }
}
