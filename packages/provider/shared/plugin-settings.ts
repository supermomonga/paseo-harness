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
const ReadinessSchema = z.object({ deepseekModels: z.boolean().optional(), otherModels: z.boolean().optional() });
const WebProviderSchema = z.object({ id: z.string(), title: z.string().optional(), description: z.string().optional(), ready: ReadinessSchema.optional() });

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
  webProviders: z.object({ search: z.array(WebProviderSchema), fetch: z.array(WebProviderSchema) }).optional(),
  webReady: z.object({ search: ReadinessSchema, fetch: ReadinessSchema }).optional(),
  goal: GoalSettingsSchema,
  systemPrompt: SystemPromptSchema,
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

// --- web search and fetch readiness (ADR 24) ---------------------------------------------------

export type WebKind = "search" | "fetch";
export type WebReadinessView = z.infer<typeof ReadinessSchema>;
type WebProviderView = z.infer<typeof WebProviderSchema>;

const TOOL: Record<WebKind, string> = { search: "web_search", fetch: "web_fetch" };
const ADD_KEY = "add the official DeepSeek provider with its API key on the Models tab";

/**
 * What agents lose with these choices: dsh leaves a web tool out of a model step whose provider
 * cannot authenticate, so the agent sees no tool rather than an error. Undefined when both kinds
 * of model keep it, or when dsh could not say.
 */
export function webWarning(kind: WebKind, ready: WebReadinessView | undefined): string | undefined {
  if (ready === undefined) return undefined;
  const { deepseekModels, otherModels } = ready;
  const tool = TOOL[kind];
  const remedy = kind === "fetch" ? `Choose Direct fetch, which needs no key, or ${ADD_KEY}.` : `To use it, ${ADD_KEY}.`;
  if (deepseekModels === false && otherModels === false) return `Agents get no ${tool} tool: no DeepSeek API key is set and no DeepSeek account is signed in. ${remedy}`;
  if (otherModels === false) return `Agents on models outside DeepSeek get no ${tool} tool. ${remedy}`;
  if (deepseekModels === false) return `Agents on DeepSeek models get no ${tool} tool. ${remedy}`;
  return undefined;
}

/**
 * Whether a choice in the dialog could serve, from each provider's own answer. Automatic search
 * follows dsh's rule: server-side search on DeepSeek models, DeepSeek Search API elsewhere.
 */
export function choiceReadiness(kind: WebKind, choice: string, providers: readonly WebProviderView[]): WebReadinessView | undefined {
  const of = (id: string) => providers.find((provider) => provider.id === id)?.ready;
  if (choice !== "") return of(choice);
  if (kind === "search") {
    const deepseekModels = of("deepseek-official")?.deepseekModels ?? of("deepseek-search-api")?.deepseekModels;
    const otherModels = of("deepseek-search-api")?.otherModels;
    return deepseekModels === undefined && otherModels === undefined ? undefined : { ...(deepseekModels !== undefined ? { deepseekModels } : {}), ...(otherModels !== undefined ? { otherModels } : {}) };
  }
  const usable = providers.filter((provider) => provider.ready !== undefined);
  if (usable.length === 0) return undefined;
  return { deepseekModels: usable.some((provider) => provider.ready?.deepseekModels), otherModels: usable.some((provider) => provider.ready?.otherModels) };
}

/** Whether a provider can serve no conversation now, so its option says that it needs a key. */
export const needsCredential = (provider: WebProviderView): boolean => provider.ready?.deepseekModels === false && provider.ready?.otherModels === false;

// --- system prompt (ADR 25) --------------------------------------------------------------------

export type SystemPromptField = z.infer<typeof SystemPromptFieldSchema>;
export type SystemPromptValuesView = z.infer<typeof SystemPromptValuesSchema>;

/** Changes the persona text and switches of dsh's system prompt; null returns a field to its default. */
export const systemPromptApplyRpc = defineRpc({
  name: "system-prompt.apply",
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
