import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-settings";
import type { ChildLimits, HarnessSessionContext, Json, PluginNamespaceState, PluginSettingsState, SettingsOp, WebProviderState, WebReadiness } from "@supermomonga/paseo-harness-protocol";
import { goalSettings } from "./goal-settings.js";
import { systemPromptSettings } from "./system-prompt-settings.js";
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

/** A provider in dsh's web registry: whether it is registered usable, and whether it can authenticate on a route. */
interface RegisteredProvider {
  available(): boolean;
  ready?(llmProvider?: string): Promise<boolean> | boolean;
}

/** The part of dsh's `web` service the tab reads. */
interface WebRuntime {
  listProviders(): { search: ReadonlyArray<ProviderInfo>; fetch: ReadonlyArray<ProviderInfo> };
  searchReady(llmProvider?: string): Promise<boolean>;
  fetchReady(llmProvider?: string): Promise<boolean>;
  /** dsh's registries, read to ask each provider about itself; absent if dsh renames them. */
  searchProviders?: ReadonlyMap<string, RegisteredProvider>;
  fetchProviders?: ReadonlyMap<string, RegisteredProvider>;
}

type ProviderInfo = { id: string; title?: string; description?: Record<string, string> | string };

/** A route dsh treats as a DeepSeek model, for asking about conversations on DeepSeek models. */
const DEEPSEEK_ROUTE = "deepseek-official";

/** Whether one provider could serve, as dsh decides before offering its tool to a model step. */
async function providerReadiness(provider: RegisteredProvider | undefined): Promise<WebReadiness | undefined> {
  if (provider === undefined) return undefined;
  try {
    if (!provider.available()) return { deepseekModels: false, otherModels: false };
    const at = async (route: string | undefined) => (await provider.ready?.(route)) ?? true;
    return { deepseekModels: await at(DEEPSEEK_ROUTE), otherModels: await at(undefined) };
  } catch {
    return undefined;
  }
}

async function providers(list: ReadonlyArray<ProviderInfo>, registry: ReadonlyMap<string, RegisteredProvider> | undefined): Promise<WebProviderState[]> {
  return Promise.all(
    list.map(async (provider) => {
      const description = typeof provider.description === "string" ? provider.description : provider.description?.en;
      const ready = await providerReadiness(registry?.get(provider.id));
      return { id: provider.id, ...(provider.title ? { title: provider.title } : {}), ...(description ? { description } : {}), ...(ready ? { ready } : {}) };
    }),
  );
}

export async function pluginSettings(ctx: Context): Promise<PluginSettingsState> {
  const namespaces: Record<string, PluginNamespaceState> = {};
  for (const descriptor of ctx.settings.describe({ redactSecrets: true })) {
    const ns = String(descriptor.ns);
    const fields = PLUGIN_FIELDS[ns];
    if (fields === undefined) continue;
    namespaces[ns] = { version: versionOf(descriptor), value: pick(descriptor.value, fields), base: pick(descriptor.base, fields), user: pick(descriptor.user, fields) };
  }
  const web = ctx.get("web" as never) as WebRuntime | undefined;
  const listed = web?.listProviders();
  // dsh leaves `web_search` and `web_fetch` out of a model step whose provider cannot
  // authenticate, so the tab says when the saved choices leave agents without them (ADR 24).
  const webReady = web
    ? await Promise.all([web.searchReady(DEEPSEEK_ROUTE), web.searchReady(undefined), web.fetchReady(DEEPSEEK_ROUTE), web.fetchReady(undefined)]).then(
        ([searchDeepseek, searchOther, fetchDeepseek, fetchOther]) => ({
          search: { deepseekModels: searchDeepseek, otherModels: searchOther },
          fetch: { deepseekModels: fetchDeepseek, otherModels: fetchOther },
        }),
        () => undefined,
      )
    : undefined;
  return {
    namespaces,
    ...(listed && web
      ? { webProviders: { search: await providers(listed.search, web.searchProviders), fetch: await providers(listed.fetch, web.fetchProviders) } }
      : {}),
    ...(webReady ? { webReady } : {}),
    goal: goalSettings(ctx),
    systemPrompt: systemPromptSettings(ctx),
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
  return await pluginSettings(ctx);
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
