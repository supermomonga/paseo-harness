import { createHash } from "node:crypto";
import type { Context } from "@deepseek-ai/cordis";
import { renderPrompt } from "@deepseek-ai/dsh-system-prompt";
import type { SystemPromptField, SystemPromptSettingsState, SystemPromptValues } from "../../provider/server/protocol.js";
import { editEntry, entryConfig, entryLayers, type Config } from "./config-editor.js";

/**
 * The parts of dsh's system prompt a deployment may change (ADR 25): the `system-prompt` plugin's
 * persona prefix and suffix around dsh's own guidance, and whether the DeepSeek Harness identity
 * line and the runtime context are included. They go through dsh's config editor, as the goal
 * round limit does (ADR 21); all four fields are volatile in dsh 0.4, so a change reaches running
 * agents without restarting the service.
 */

const ENTRY = "system-prompt";
const FIELDS: readonly SystemPromptField[] = ["personaPrefix", "personaSuffix", "includeHarnessIdentity", "includeRuntimeContext"];
/** dsh-system-prompt's own defaults. */
const DEFAULTS: SystemPromptValues = { personaPrefix: "", personaSuffix: "", includeHarnessIdentity: true, includeRuntimeContext: true };
/** The variables dsh registers for prompt templates. */
export const PROMPT_VARIABLES = ["model", "provider"];
/** Longer persona text would crowd the model's context with every request. */
const MAX_TEXT = 20_000;

function valuesOf(config: Config | undefined, fallback: SystemPromptValues): SystemPromptValues {
  const text = (field: "personaPrefix" | "personaSuffix") => (typeof config?.[field] === "string" ? (config[field] as string) : fallback[field]);
  const flag = (field: "includeHarnessIdentity" | "includeRuntimeContext") => (typeof config?.[field] === "boolean" ? (config[field] as boolean) : fallback[field]);
  return {
    personaPrefix: text("personaPrefix"),
    personaSuffix: text("personaSuffix"),
    includeHarnessIdentity: flag("includeHarnessIdentity"),
    includeRuntimeContext: flag("includeRuntimeContext"),
  };
}

const versionOf = (override: Config | undefined) =>
  createHash("sha256")
    .update(JSON.stringify(FIELDS.map((field) => override?.[field] ?? null)))
    .digest("hex")
    .slice(0, 16);

/**
 * Why dsh would refuse a persona template, or undefined: it renders the text with dsh's own
 * renderer, which rejects malformed and unknown `{{name}}` references.
 */
export function templateProblem(name: string, text: string): string | undefined {
  try {
    renderPrompt({
      sections: [{ name, order: 0, text }],
      contexts: [],
      tools: [],
      variables: Object.fromEntries(PROMPT_VARIABLES.map((variable) => [variable, variable])),
    } as unknown as Parameters<typeof renderPrompt>[0]);
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

export function systemPromptSettings(ctx: Context): SystemPromptSettingsState {
  const found = entryLayers(ctx, ENTRY);
  if (found === undefined) return { available: false, value: DEFAULTS, base: DEFAULTS, custom: [], version: "", variables: PROMPT_VARIABLES };
  const base = valuesOf(found.inherited, DEFAULTS);
  const value = valuesOf(entryConfig(ctx, ENTRY), base);
  return {
    available: true,
    value,
    base,
    custom: FIELDS.filter((field) => value[field] !== base[field]),
    version: versionOf(found.override),
    variables: PROMPT_VARIABLES,
  };
}

/**
 * Changes the given fields; null returns a field to the value it inherits. Refuses invalid
 * templates and a write from a screen that read older settings.
 */
export async function applySystemPromptSettings(
  ctx: Context,
  changes: Partial<Record<SystemPromptField, string | boolean | null>>,
  version: string,
): Promise<SystemPromptSettingsState> {
  for (const [field, value] of Object.entries(changes) as Array<[SystemPromptField, string | boolean | null]>) {
    if (!FIELDS.includes(field)) throw new Error(`The System prompt dialog does not edit "${field}".`);
    if (value === null) continue;
    if (field === "personaPrefix" || field === "personaSuffix") {
      if (typeof value !== "string") throw new Error(`${field} must be text.`);
      if (value.length > MAX_TEXT) throw new Error(`${field} is longer than ${MAX_TEXT.toLocaleString("en-US")} characters.`);
      const problem = templateProblem(field === "personaPrefix" ? "persona prefix" : "persona suffix", value);
      if (problem) throw new Error(problem);
    } else if (typeof value !== "boolean") throw new Error(`${field} must be on or off.`);
  }
  const found = entryLayers(ctx, ENTRY);
  if (found === undefined) throw new Error("dsh's system prompt plugin is not loaded, so it cannot be configured.");
  if (versionOf(found.override) !== version) throw new Error("The system prompt settings changed after the screen loaded them. Reload and try again.");
  await editEntry(ctx, ENTRY, (current, inherited) => {
    const next = { ...current };
    for (const [field, value] of Object.entries(changes)) {
      if (value === undefined) continue;
      if (value !== null) next[field] = value;
      else if (inherited[field] !== undefined) next[field] = inherited[field];
      else delete next[field];
    }
    return next;
  });
  return systemPromptSettings(ctx);
}
