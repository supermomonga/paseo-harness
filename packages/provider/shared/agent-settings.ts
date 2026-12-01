import { defineRpc, type RpcOutput } from "@getpaseo/plugin";
import { z } from "zod";

const GoalSettingsSchema = z.object({
  available: z.boolean(),
  /** The limit new goals get. */
  value: z.number(),
  /** The limit without the user's setting. */
  base: z.number(),
  /** The user's setting, when there is one. */
  custom: z.number().optional(),
  version: z.string(),
});

/** dsh's round limit for new goals (ADR 21). */
export const goalSettingsRpc = defineRpc({ name: "goals.settings", input: z.object({}), output: GoalSettingsSchema });

/** Sets the round limit for new goals, or returns it to dsh's default when null. */
export const goalSettingsApplyRpc = defineRpc({
  name: "goals.settings.apply",
  input: z.object({ maxRounds: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable(), version: z.string() }),
  output: GoalSettingsSchema,
});

export type GoalSettingsView = RpcOutput<typeof goalSettingsRpc>;

/** Reads a typed round limit: empty is dsh's default (null); anything else must be a whole number of 1 or more. */
export function parseRoundLimit(text: string): { ok: true; value: number | null } | { ok: false } {
  const trimmed = text.trim();
  if (trimmed === "") return { ok: true, value: null };
  if (!/^\d+$/u.test(trimmed)) return { ok: false };
  const value = Number(trimmed);
  return Number.isSafeInteger(value) && value >= 1 ? { ok: true, value } : { ok: false };
}
