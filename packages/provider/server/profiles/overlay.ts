import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { composePrompt, GLOBAL_SCOPE, skillUsed } from "../../shared/profile-rules.js";
import { BUNDLE_DIGEST } from "../generated/bundle-files.js";
import type { AdminProcess } from "../admin.js";
import type { Json } from "../protocol.js";
import { ownBundles, patchFile, readJson, writeIfChanged } from "./files.js";
import type { ProfileDefinition, ProfilesState } from "./store.js";

/**
 * The layer that puts a Harness profile's own system prompt and Skills over Global's settings
 * (ADR 65). dsh replaces a row's whole configuration, so the layer repeats Global's configuration in
 * force and changes only the fields a profile owns.
 */

const PROMPT = "system-prompt";
const SKILL_FILES = "skill-filesystem";
const SKILL_TOOL = "tool-skill";
/** The dsh rows a profile's layer replaces. */
export const LAYER_ROWS = [PROMPT, SKILL_FILES, SKILL_TOOL] as const;
export type LayerRows = Readonly<Record<string, Readonly<Record<string, Json>>>>;

const texts = (value: unknown): string[] => (Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : []);
const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** The Skills a profile leaves out, by the choices of the profile and of Global. */
export const excludedSkills = (profile: Pick<ProfileDefinition, "skills">, state: Pick<ProfilesState, "globalSkills">): string[] =>
  [...new Set([...Object.keys(state.globalSkills), ...Object.keys(profile.skills)])].filter((name) => !skillUsed(name, profile.skills, state.globalSkills)).sort();

const changesPrompt = ({ prompt }: ProfileDefinition) => [prompt.prefix, prompt.suffix].some((part) => part.mode === "replace" || (part.mode === "append" && part.text.trim() !== ""));

export interface LayerInput {
  readonly profile: ProfileDefinition;
  readonly state: Pick<ProfilesState, "globalSkills">;
  /** The profile's Skills folder, when it has any Skill. */
  readonly skillsFolder?: string | undefined;
}

/** Whether a profile's layer replaces any row, and so needs Global's configuration of them. */
export const needsLayer = ({ profile, state, skillsFolder }: LayerInput): boolean => changesPrompt(profile) || skillsFolder !== undefined || excludedSkills(profile, state).length > 0;

/** The patch rows of a profile's layer. */
export function layerRows(input: LayerInput, global: LayerRows): Array<{ id: string; config: Record<string, Json> }> {
  const { profile, state, skillsFolder } = input;
  const rows: Array<{ id: string; config: Record<string, Json> }> = [];
  if (changesPrompt(profile)) {
    const config = global[PROMPT] ?? {};
    rows.push({
      id: PROMPT,
      config: { ...config, personaPrefix: composePrompt(text(config.personaPrefix), profile.prompt.prefix), personaSuffix: composePrompt(text(config.personaSuffix), profile.prompt.suffix) },
    });
  }
  if (skillsFolder !== undefined) {
    const config = global[SKILL_FILES] ?? {};
    rows.push({ id: SKILL_FILES, config: { ...config, customSkillDirs: [...texts(config.customSkillDirs), skillsFolder] } });
  }
  const excluded = excludedSkills(profile, state);
  if (excluded.length > 0) {
    const config = global[SKILL_TOOL] ?? {};
    rows.push({ id: SKILL_TOOL, config: { ...config, excludedSkills: [...new Set([...texts(config.excludedSkills), ...excluded])] } });
  }
  return rows;
}

/** JSON is YAML, so the layer needs no YAML writer. */
export const layerText = (rows: readonly unknown[]): string => `# Written by Paseo Harness from this profile's settings. Changes made here are lost.\n${JSON.stringify(rows, null, 2)}\n`;

const cacheFile = (home: string) => join(home, "cache", "paseo-harness", "profile-rows.json");

/** What Global's configuration of the layer's rows depends on. */
async function rowsKey(home: string, entry: string): Promise<string> {
  const files = await Promise.all([patchFile(home, GLOBAL_SCOPE), join(home, "cordis.patch.yml")].map((file) => readFile(file, "utf8").catch(() => "")));
  return createHash("sha256")
    .update(JSON.stringify([BUNDLE_DIGEST, entry, await ownBundles(home, GLOBAL_SCOPE), files]))
    .digest("hex");
}

/** Global's configuration of the layer's rows, if it was read since it last changed. */
export async function cachedRows(home: string, entry: string): Promise<LayerRows | undefined> {
  const cached = await readJson(cacheFile(home));
  return cached !== undefined && cached.key === (await rowsKey(home, entry)) ? (cached.rows as LayerRows) : undefined;
}

/** Reads Global's configuration of the layer's rows from a process that runs Global, and keeps it. */
export async function readRows(home: string, entry: string, admin: AdminProcess): Promise<LayerRows> {
  const key = await rowsKey(home, entry);
  const rows = await admin.run({ kind: "profile.rows", ids: [...LAYER_ROWS] });
  await writeIfChanged(cacheFile(home), `${JSON.stringify({ key, rows })}\n`);
  return rows;
}

