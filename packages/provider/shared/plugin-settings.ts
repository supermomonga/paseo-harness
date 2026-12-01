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

/** dsh's round limit for new goals (ADR 21), edited on the Plugins tab's Goal (ADR 23). */
export const goalSettingsRpc = defineRpc({ name: "goals.settings", input: z.object({}), output: GoalSettingsSchema });

/** Sets the round limit for new goals, or returns it to dsh's default when null. */
export const goalSettingsApplyRpc = defineRpc({
  name: "goals.settings.apply",
  input: z.object({ maxRounds: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable(), version: z.string() }),
  output: GoalSettingsSchema,
});

export type GoalSettingsView = RpcOutput<typeof goalSettingsRpc>;

/** Reads a typed round limit: empty is dsh's default (null); anything else must be a whole number of 1 or more. */
export const parseRoundLimit = (text: string) => parseWhole(text, 1);

const JsonRecord = z.record(z.string(), z.any());

const NamespaceSchema = z.object({ version: z.string(), value: JsonRecord, base: JsonRecord, user: JsonRecord });
const WebProviderSchema = z.object({ id: z.string(), title: z.string().optional(), description: z.string().optional() });

const PluginSettingsSchema = z.object({
  namespaces: z.record(z.string(), NamespaceSchema),
  webProviders: z.object({ search: z.array(WebProviderSchema), fetch: z.array(WebProviderSchema) }).optional(),
  goal: GoalSettingsSchema,
});

/** The dsh plugin settings the Plugins tab edits, as dsh Web's Plugins page does (ADR 23). */
export const pluginSettingsRpc = defineRpc({ name: "plugins.settings", input: z.object({}), output: PluginSettingsSchema });

const OpSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("set"), path: z.array(z.string()).length(1), value: z.any() }),
  z.object({ op: z.literal("unset"), path: z.array(z.string()).length(1) }),
]);

/** Writes the shown fields of one dsh plugin namespace through dsh's settings service. */
export const pluginSettingsApplyRpc = defineRpc({
  name: "plugins.settings.apply",
  input: z.object({ ns: z.string().min(1), ops: z.array(OpSchema).max(8), version: z.string() }),
  output: PluginSettingsSchema,
});

export type PluginSettingsView = RpcOutput<typeof pluginSettingsRpc>;
export type PluginNamespaceView = PluginSettingsView["namespaces"][string];
export type PluginOp = z.infer<typeof OpSchema>;

/** Reads a typed whole number: empty is the default (null); otherwise at least `min`. */
export function parseWhole(text: string, min: number, max = Number.MAX_SAFE_INTEGER): { ok: true; value: number | null } | { ok: false } {
  const trimmed = text.trim();
  if (trimmed === "") return { ok: true, value: null };
  if (!/^\d+$/u.test(trimmed)) return { ok: false };
  const value = Number(trimmed);
  return Number.isSafeInteger(value) && value >= min && value <= max ? { ok: true, value } : { ok: false };
}

/**
 * The operations that turn a namespace's user settings into the drafted ones: a field drafted as
 * null returns to the default, and one equal to the user's setting is left alone.
 */
export function fieldOps(user: Readonly<Record<string, unknown>>, draft: Readonly<Record<string, unknown>>): PluginOp[] {
  const ops: PluginOp[] = [];
  for (const [field, value] of Object.entries(draft)) {
    if (value === undefined) continue;
    if (value === null) {
      if (user[field] !== undefined) ops.push({ op: "unset", path: [field] });
    } else if (user[field] !== value) ops.push({ op: "set", path: [field], value });
  }
  return ops;
}
