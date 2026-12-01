import { createHash } from "node:crypto";
import type { Context } from "@deepseek-ai/cordis";
import type { GoalSettingsState } from "@supermomonga/paseo-harness-protocol";

/**
 * The round limit dsh gives a new goal (ADR 21): the `goal` plugin's `defaultMaxGoalRounds`.
 * dsh's settings service edits only volatile fields and this one is not, so it is read and
 * written through dsh's config editor, which the settings service itself writes through: the
 * profile patch keeps its comments, and the value is checked against the plugin's schema.
 */

const ENTRY = "goal";
const FIELD = "defaultMaxGoalRounds";
/** dsh-goal's own default. */
export const DSH_DEFAULT_ROUNDS = 256;

type Config = Record<string, unknown>;

/** The part of dsh's config editor this module uses. */
interface ConfigEditor {
  entries(): Array<{ options: { id: string } }>;
  configuration(): Array<{ entry: { options: { id: string } }; inherited: Config; override: Config }>;
  edit(entry: unknown, change: (current: Config, inherited: Config) => Config): Promise<void>;
}

const roundsAt = (config: Config | undefined): number | undefined => {
  const value = config?.[FIELD];
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
};

const editorOf = (ctx: Context) => ctx.get("configEditor" as never) as ConfigEditor | undefined;

function layers(ctx: Context): { inherited: Config; override: Config } | undefined {
  const row = editorOf(ctx)
    ?.configuration()
    .find((candidate) => candidate.entry.options.id === ENTRY);
  return row === undefined ? undefined : { inherited: row.inherited, override: row.override };
}

const versionOf = (override: Config | undefined) =>
  createHash("sha256")
    .update(JSON.stringify(override?.[FIELD] ?? null))
    .digest("hex")
    .slice(0, 16);

export function goalSettings(ctx: Context): GoalSettingsState {
  const found = layers(ctx);
  if (found === undefined) return { available: false, value: DSH_DEFAULT_ROUNDS, base: DSH_DEFAULT_ROUNDS, version: "" };
  const base = roundsAt(found.inherited) ?? DSH_DEFAULT_ROUNDS;
  const custom = roundsAt(found.override);
  return { available: true, value: custom ?? base, base, ...(custom !== undefined ? { custom } : {}), version: versionOf(found.override) };
}

/** Sets the limit, or removes the user's setting when null. Refuses a write from a stale screen. */
export async function applyGoalSettings(ctx: Context, maxRounds: number | null, version: string): Promise<GoalSettingsState> {
  if (maxRounds !== null && !(Number.isSafeInteger(maxRounds) && maxRounds > 0)) throw new Error("The round limit must be a whole number of 1 or more.");
  const editor = editorOf(ctx);
  const entry = editor?.entries().find((candidate) => candidate.options.id === ENTRY);
  const found = layers(ctx);
  if (editor === undefined || entry === undefined || found === undefined) throw new Error("dsh's goal plugin is not loaded, so its round limit cannot be changed.");
  if (versionOf(found.override) !== version) throw new Error("The round limit changed after the screen loaded it. Reload and try again.");
  await editor.edit(entry, (current) => {
    const next = { ...current };
    if (maxRounds === null) delete next[FIELD];
    else next[FIELD] = maxRounds;
    return next;
  });
  return goalSettings(ctx);
}
