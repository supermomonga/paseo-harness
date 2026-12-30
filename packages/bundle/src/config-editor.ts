import type { Context, FiberState } from "@deepseek-ai/cordis";

/**
 * dsh's config editor, through which its settings service writes: it edits any field of a profile
 * entry, checks the result against the plugin's schema, keeps the patch file's comments, and drops
 * the entry's row when the result equals the inherited configuration (ADR 21). Used for fields
 * the settings service will not write because they are not volatile.
 */

export type Config = Record<string, unknown>;

/** The states of a cordis fiber this Bundle reads. cordis declares them as a const enum, which has no value at run time. */
export const FIBER = { pending: 0, active: 2, failed: 3 } as const satisfies Record<string, FiberState>;

interface ConfigEditor {
  entries(): Array<{ options: { id: string; config?: unknown }; fiber?: { state: FiberState } }>;
  configuration(): Array<{ entry: { options: { id: string } }; inherited: Config; override: Config }>;
  edit(entry: unknown, change: (current: Config, inherited: Config) => Config): Promise<void>;
  /** As `edit`, for an entry whose plugin does not run, which has no schema to check against. */
  editRow(entry: unknown, change: (current: Config, inherited: Config) => Config): Promise<void>;
}

const editorOf = (ctx: Context) => ctx.get("configEditor" as never) as ConfigEditor | undefined;

/** An entry's inherited configuration and the user's own, or undefined when dsh does not load it. */
export function entryLayers(ctx: Context, id: string): { inherited: Config; override: Config } | undefined {
  const row = editorOf(ctx)
    ?.configuration()
    .find((candidate) => candidate.entry.options.id === id);
  return row === undefined ? undefined : { inherited: row.inherited, override: row.override };
}

/** Rewrites an entry's configuration in the profile patch. */
export async function editEntry(ctx: Context, id: string, change: (current: Config, inherited: Config) => Config): Promise<void> {
  const editor = editorOf(ctx);
  const entry = editor?.entries().find((candidate) => candidate.options.id === id);
  if (editor === undefined || entry === undefined) throw new Error(`dsh's "${id}" plugin is not loaded, so it cannot be configured.`);
  // A plugin that did not start, for example for want of a setting, is configured without its check.
  await (entry.fiber?.state === FIBER.active ? editor.edit(entry, change) : editor.editRow(entry, change));
}

/** An entry's configuration in force: the inherited one with the user's patch applied. */
export function entryConfig(ctx: Context, id: string): Config | undefined {
  const config = editorOf(ctx)
    ?.entries()
    .find((candidate) => candidate.options.id === id)?.options.config;
  return config && typeof config === "object" ? structuredClone(config as Config) : undefined;
}
