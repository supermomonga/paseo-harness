import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-settings";
import type { ChildLimits, HarnessSessionContext, Json, PluginNamespaceState, PluginSettingsState, SettingsOp, WebProviderState } from "@supermomonga/paseo-harness-protocol";
import { goalSettings } from "./goal-settings.js";
import { versionOf } from "./models-settings.js";

/**
 * The settings of dsh's built-in plugins that the plugin's Plugins tab edits, as dsh Web's
 * Plugins page does (ADR 23): read and written through dsh's settings service, which edits only
 * the fields a plugin marks volatile and checks them against its schema.
 */

/** The namespaces the Plugins tab reads, and the fields of each it shows. */
export const PLUGIN_FIELDS: Readonly<Record<string, readonly string[]>> = {
  "bash-sandbox": ["timeoutMs", "maxOutputBytes"],
  "pwsh-sandbox": ["timeoutMs", "maxOutputBytes"],
  "agent-loop": ["maxParallelToolCalls"],
  web: ["searchProvider", "fetchProvider"],
  "web-deepseek-api": ["count"],
  subagent: ["maxDepth", "maxActiveSubagents"],
  "session-log-deepseek": ["enabled"],
};

const pick = (value: unknown, fields: readonly string[]): Record<string, Json> => {
  const source = value && typeof value === "object" ? (value as Record<string, Json>) : {};
  return Object.fromEntries(fields.filter((field) => source[field] !== undefined).map((field) => [field, source[field]!]));
};

type WebRuntime = { listProviders(): { search: ReadonlyArray<ProviderInfo>; fetch: ReadonlyArray<ProviderInfo> } };
type ProviderInfo = { id: string; title?: string; description?: Record<string, string> | string };

function providers(list: ReadonlyArray<ProviderInfo>): WebProviderState[] {
  return list.map((provider) => {
    const description = typeof provider.description === "string" ? provider.description : provider.description?.en;
    return { id: provider.id, ...(provider.title ? { title: provider.title } : {}), ...(description ? { description } : {}) };
  });
}

export function pluginSettings(ctx: Context): PluginSettingsState {
  const namespaces: Record<string, PluginNamespaceState> = {};
  for (const descriptor of ctx.settings.describe({ redactSecrets: true })) {
    const ns = String(descriptor.ns);
    const fields = PLUGIN_FIELDS[ns];
    if (fields === undefined) continue;
    namespaces[ns] = { version: versionOf(descriptor), value: pick(descriptor.value, fields), base: pick(descriptor.base, fields), user: pick(descriptor.user, fields) };
  }
  const web = ctx.get("web" as never) as WebRuntime | undefined;
  const listed = web?.listProviders();
  return {
    namespaces,
    ...(listed ? { webProviders: { search: providers(listed.search), fetch: providers(listed.fetch) } } : {}),
    goal: goalSettings(ctx),
  };
}

/** Writes one namespace's shown fields. Refuses a write from a screen that read older settings. */
export async function applyPluginSettings(ctx: Context, ns: string, ops: readonly SettingsOp[], version: string): Promise<PluginSettingsState> {
  const fields = PLUGIN_FIELDS[ns];
  if (fields === undefined) throw new Error(`The Plugins tab does not edit "${ns}".`);
  for (const op of ops) if (op.path.length !== 1 || !fields.includes(op.path[0]!)) throw new Error(`The Plugins tab does not edit ${ns}.${op.path.join(".")}.`);
  const descriptor = ctx.settings.describe({ redactSecrets: true }).find((candidate) => String(candidate.ns) === ns);
  if (descriptor === undefined) throw new Error(`dsh's "${ns}" plugin is not loaded, so it cannot be configured.`);
  if (versionOf(descriptor) !== version) throw new Error("These settings changed after the screen loaded them. Reload and try again.");
  if (ops.length > 0) await ctx.settings.mutate(ns, ops, descriptor.revision);
  return pluginSettings(ctx);
}

/**
 * dsh's subagent limits in this process, which the harness's `subagent` children follow (ADR 23):
 * `maxDepth` and `maxActiveSubagents` of the `subagent` plugin, else the host's.
 */
export function subagentLimits(ctx: Context, fallback: ChildLimits): ChildLimits {
  const value = ctx.settings.describe({ redactSecrets: true }).find((descriptor) => String(descriptor.ns) === "subagent")?.value as
    | { maxDepth?: unknown; maxActiveSubagents?: unknown }
    | undefined;
  const whole = (candidate: unknown, min: number) => (typeof candidate === "number" && Number.isSafeInteger(candidate) && candidate >= min ? candidate : undefined);
  return { maxDepth: whole(value?.maxDepth, 0) ?? fallback.maxDepth, maxActiveChildren: whole(value?.maxActiveSubagents, 1) ?? fallback.maxActiveChildren };
}

/** The host's session context with dsh's subagent limits. */
export const withSubagentLimits = (ctx: Context, context: HarnessSessionContext): HarnessSessionContext => ({ ...context, limits: subagentLimits(ctx, context.limits) });
