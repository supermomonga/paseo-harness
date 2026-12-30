import { defineRpc, type RpcOutput } from "@getpaseo/plugin";
import { z } from "zod";
import type { KeyDraft, KeyView } from "./models-logic.js";
import { apiKeyFailure } from "./provider-rules.js";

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

/** dsh's round limit for new goals (ADR 21), edited on the Built-in tools tab's Goal (ADR 23). */
export const goalSettingsRpc = defineRpc({ name: "goals.settings", permissions: "daemon.read", input: z.object({}), output: GoalSettingsSchema });

/** Sets the round limit for new goals, or returns it to dsh's default when null. */
export const goalSettingsApplyRpc = defineRpc({
  name: "goals.settings.apply",
  permissions: "daemon.manage",
  input: z.object({ maxRounds: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable(), version: z.string() }),
  output: GoalSettingsSchema,
});

export type GoalSettingsView = RpcOutput<typeof goalSettingsRpc>;

/** Reads a typed round limit: empty is dsh's default (null); anything else must be a whole number of 1 or more. */
export const parseRoundLimit = (text: string) => parseWhole(text, 1);

const JsonRecord = z.record(z.string(), z.any());

const NamespaceSchema = z.object({ version: z.string(), value: JsonRecord, base: JsonRecord, user: JsonRecord });
const ReadinessSchema = z.object({ deepseekModels: z.boolean().optional(), otherModels: z.boolean().optional() });
const WebEntrySchema = z.object({ id: z.string().min(1).max(128), enabled: z.boolean() });
const WebRowSchema = WebEntrySchema.extend({
  registered: z.boolean(),
  title: z.string(),
  description: z.string().optional(),
  ready: ReadinessSchema.optional(),
  vendor: z.string().optional(),
  needsKey: z.boolean().optional(),
});
const WebTimeoutFieldSchema = z.enum(["searchTimeoutMs", "searchTotalTimeoutMs", "fetchTimeoutMs", "fetchTotalTimeoutMs"]);
const WebTimeoutsSchema = z.object({
  searchTimeoutMs: z.number(),
  searchTotalTimeoutMs: z.number(),
  fetchTimeoutMs: z.number(),
  fetchTotalTimeoutMs: z.number(),
});
const CredentialSchema = z.object({ configured: z.boolean(), writable: z.boolean(), source: z.string().optional(), masked: z.string().optional() });
const WebSettingsSchema = z.object({
  version: z.string(),
  search: z.array(WebRowSchema),
  fetch: z.array(WebRowSchema),
  defaults: z.object({ search: z.array(WebEntrySchema), fetch: z.array(WebEntrySchema) }),
  timeouts: z.object({
    value: WebTimeoutsSchema,
    base: WebTimeoutsSchema,
    user: WebTimeoutsSchema.partial(),
    limits: z.object({ min: z.number(), maxPerProvider: z.number(), maxTotal: z.number() }),
  }),
  keys: z.array(z.object({ id: z.string(), name: z.string(), ref: z.string(), keyUrl: z.string(), credential: CredentialSchema.optional() })),
  credentialError: z.string().optional(),
});

const SystemPromptValuesSchema = z.object({
  personaPrefix: z.string(),
  personaSuffix: z.string(),
  includeHarnessIdentity: z.boolean(),
  includeRuntimeContext: z.boolean(),
});

const SystemPromptFieldSchema = z.enum(["personaPrefix", "personaSuffix", "includeHarnessIdentity", "includeRuntimeContext"]);

const SystemPromptSchema = z.object({
  available: z.boolean(),
  value: SystemPromptValuesSchema,
  base: SystemPromptValuesSchema,
  custom: z.array(SystemPromptFieldSchema),
  version: z.string(),
  variables: z.array(z.string()),
});

const PluginSettingsSchema = z.object({
  namespaces: z.record(z.string(), NamespaceSchema),
  web: WebSettingsSchema.optional(),
  goal: GoalSettingsSchema,
  systemPrompt: SystemPromptSchema,
});

/** The dsh plugin settings the Built-in tools tab edits, as dsh Web's Plugins page does (ADR 23). */
export const pluginSettingsRpc = defineRpc({ name: "plugins.settings", permissions: "daemon.read", input: z.object({}), output: PluginSettingsSchema });

const OpSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("set"), path: z.array(z.string()).length(1), value: z.any() }),
  z.object({ op: z.literal("unset"), path: z.array(z.string()).length(1) }),
]);

/** Writes the shown fields of one dsh plugin namespace through dsh's settings service. */
export const pluginSettingsApplyRpc = defineRpc({
  name: "plugins.settings.apply",
  permissions: "daemon.manage",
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

// --- web search and fetch (ADR 32, ADR 33) ---------------------------------------------------

/** Saves the Web search and fetch dialog: both orders, the time limits, and the vendors' API keys. */
export const webSettingsApplyRpc = defineRpc({
  name: "web.settings.apply",
  permissions: "daemon.manage",
  input: z.object({
    search: z.array(WebEntrySchema).max(64).nullable().optional(),
    fetch: z.array(WebEntrySchema).max(64).nullable().optional(),
    timeouts: z.partialRecord(WebTimeoutFieldSchema, z.number().int().nullable()).optional(),
    keys: z.array(z.object({ ref: z.string().min(1), value: z.string().max(4096).nullable() })).max(16).optional(),
    version: z.string(),
  }),
  output: PluginSettingsSchema,
});

export type WebKind = "search" | "fetch";
export type WebSettingsView = z.infer<typeof WebSettingsSchema>;
export type WebRowView = z.infer<typeof WebRowSchema>;
export type WebEntryView = z.infer<typeof WebEntrySchema>;
export type WebTimeoutField = z.infer<typeof WebTimeoutFieldSchema>;
export type WebKeyView = WebSettingsView["keys"][number];
export type WebSettingsChanges = z.input<typeof webSettingsApplyRpc.input>;

const TOOL: Record<WebKind, string> = { search: "web_search", fetch: "web_fetch" };

/**
 * What agents lose with this order: dsh offers a web tool only while some switched-on Web provider
 * could serve the conversation's model (ADR 32), so the agent sees no tool rather than an error.
 * Undefined when both kinds of model keep it, or when it cannot be told.
 */
export function webWarning(kind: WebKind, rows: readonly Pick<WebRowView, "enabled" | "registered" | "ready">[]): string | undefined {
  const tool = TOOL[kind];
  const on = rows.filter((row) => row.enabled && row.registered);
  if (on.length === 0) return `Agents get no ${tool} tool: no web provider for ${kind} is switched on.`;
  const deepseekModels = on.some((row) => row.ready?.deepseekModels !== false);
  const otherModels = on.some((row) => row.ready?.otherModels !== false);
  const remedy = "Switch on a keyless web provider, or save an API key for a switched-on one.";
  if (!deepseekModels && !otherModels) return `Agents get no ${tool} tool: none of the switched-on web providers can be used now. ${remedy}`;
  if (!otherModels) return `Agents on models outside DeepSeek get no ${tool} tool. ${remedy}`;
  if (!deepseekModels) return `Agents on DeepSeek models get no ${tool} tool. ${remedy}`;
  return undefined;
}

/** DeepSeek's Web providers, which use the DeepSeek API key or account of the Models tab. */
const DEEPSEEK_IDS = new Set(["deepseek-official", "deepseek-search-api", "deepseek-fetch-api"]);

/** A short status for a row, or undefined when it can be used on every model. */
export function webRowStatus(row: WebRowView): { text: string; tone: "muted" | "notice" } | undefined {
  if (!row.registered) return { text: "Not loaded: the dsh plugin that provides it is off.", tone: "notice" };
  const { deepseekModels, otherModels } = row.ready ?? {};
  if (deepseekModels !== false && otherModels !== false) return undefined;
  if (deepseekModels === false && otherModels === false) {
    // A row waiting for its key is expected, not a fault: keyed rows are on by default (ADR 33).
    if (row.needsKey) return { text: "Skipped until its API key is saved below.", tone: "muted" };
    if (DEEPSEEK_IDS.has(row.id)) return { text: "Skipped until a DeepSeek API key is set on the Models tab.", tone: "muted" };
    return { text: "Cannot be used now.", tone: row.enabled ? "notice" : "muted" };
  }
  return { text: otherModels === false ? "Only in conversations on DeepSeek models." : "Not in conversations on DeepSeek models.", tone: "muted" };
}

/** The order with one row moved up (-1) or down (+1). */
export function moveRow<Row>(rows: readonly Row[], index: number, delta: -1 | 1): Row[] {
  const target = index + delta;
  if (index < 0 || index >= rows.length || target < 0 || target >= rows.length) return [...rows];
  const next = [...rows];
  [next[index], next[target]] = [next[target]!, next[index]!];
  return next;
}

/** Whether two orders list the same rows, in the same order, switched the same way. */
export const sameWebOrder = (a: readonly WebEntryView[], b: readonly WebEntryView[]): boolean =>
  a.length === b.length && a.every((entry, index) => entry.id === b[index]!.id && entry.enabled === b[index]!.enabled);

/**
 * The key field of one vendor. A key saved in dsh's credential store shows its masked preview;
 * without one, the vendor's keyed Web providers are skipped. Environment variables are not used
 * (ADR 62).
 */
export function webKeyView(key: WebKeyView, draft: KeyDraft): Pick<KeyView, "placeholder" | "hint" | "failure" | "saved"> {
  const info = key.credential;
  const saved = info?.configured && info.source === "file" ? { ref: key.ref, masked: info.masked, writable: info.writable } : undefined;
  const placeholder = draft.kind === "untouched" && saved ? (saved.masked ?? "••••••••") : "Enter your API key";
  let hint: KeyView["hint"];
  if (draft.kind !== "untouched" || saved) hint = undefined;
  else if (info === undefined) hint = { text: "Whether a key is set could not be read.", tone: "muted" };
  else hint = { text: `No key: its keyed web providers are skipped. Get one at ${key.keyUrl}`, tone: "muted" };
  const shape = apiKeyFailure(draft.kind === "typed" ? draft.text : "");
  const failure =
    shape === "keyBlank"
      ? { text: "Enter the API key, or leave the field empty to keep the stored one.", requirement: false }
      : shape
        ? { text: "This API key is not in a valid format. Please check it.", requirement: false }
        : undefined;
  return { placeholder, hint, failure, saved };
}

/** Seconds as the dialog shows a time limit stored in milliseconds. */
export const secondsOf = (ms: number): string => (ms % 1000 === 0 ? String(ms / 1000) : (ms / 1000).toFixed(1));

/** Reads a typed time limit in whole seconds: empty is the default (null). */
export function parseSeconds(text: string, minMs: number, maxMs: number): { ok: true; value: number | null } | { ok: false } {
  const parsed = parseWhole(text, Math.ceil(minMs / 1000), Math.floor(maxMs / 1000));
  return parsed.ok ? { ok: true, value: parsed.value === null ? null : parsed.value * 1000 } : parsed;
}

// --- system prompt (ADR 25) --------------------------------------------------------------------

export type SystemPromptField = z.infer<typeof SystemPromptFieldSchema>;
export type SystemPromptValuesView = z.infer<typeof SystemPromptValuesSchema>;

/** Changes the persona text and switches of dsh's system prompt; null returns a field to its default. */
export const systemPromptApplyRpc = defineRpc({
  name: "system-prompt.apply",
  permissions: "daemon.manage",
  input: z.object({
    changes: z
      .object({
        personaPrefix: z.string().max(20_000).nullable(),
        personaSuffix: z.string().max(20_000).nullable(),
        includeHarnessIdentity: z.boolean().nullable(),
        includeRuntimeContext: z.boolean().nullable(),
      })
      .partial(),
    version: z.string(),
  }),
  output: PluginSettingsSchema,
});

/**
 * Why dsh would refuse a persona template, checked as dsh renders it: every `{{...}}` group that a
 * later `}}` closes must be a lower-case name dsh registers; a lone `{{` is plain text.
 */
export function templateIssue(text: string, variables: readonly string[]): string | undefined {
  let at = text.indexOf("{{");
  while (at >= 0) {
    const group = /^\{\{([^{}]*)\}\}/u.exec(text.slice(at));
    if (group === null) {
      if (text.indexOf("}}", at + 2) >= 0) return `"${text.slice(at, at + 16)}…" is not a complete {{name}} reference.`;
      at = text.indexOf("{{", at + 2);
      continue;
    }
    const name = group[1]!;
    if (!/^[a-z][a-z0-9_]*$/u.test(name)) return `"{{${name}}}" is not a valid reference; names are lower-case, such as {{model}}.`;
    if (!variables.includes(name)) return `"{{${name}}}" is not a variable dsh knows. Use ${variables.map((variable) => `{{${variable}}}`).join(" or ")}.`;
    at = text.indexOf("{{", at + group[0].length);
  }
  return undefined;
}

/** The changes that turn the values in force into the drafted ones; a field back at its base returns to the default. */
export type SystemPromptChanges = { [K in SystemPromptField]?: SystemPromptValuesView[K] | null };

export function systemPromptChanges(value: SystemPromptValuesView, base: SystemPromptValuesView, draft: Partial<SystemPromptValuesView>): SystemPromptChanges {
  const changes: Record<string, string | boolean | null> = {};
  for (const field of Object.keys(draft) as SystemPromptField[]) {
    const next = draft[field];
    if (next === undefined || next === value[field]) continue;
    changes[field] = next === base[field] ? null : next;
  }
  return changes as SystemPromptChanges;
}
