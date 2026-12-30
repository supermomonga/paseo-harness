/**
 * Harness profiles (ADR 65): the rules the server, the Bundle, and the plugin's screens share.
 * Kept free of zod and the plugin SDK, because the Bundle is built with it.
 */

/** The scope whose dsh plugins, settings, and Skills reach every Harness profile. */
export const GLOBAL_SCOPE = "global";
/** The Harness profile every installation has. It cannot be renamed or deleted. */
export const DEFAULT_PROFILE_ID = "default";
/** The provider option Paseo stores the agent's Harness profile under. */
export const PROFILE_OPTION = "harness_profile";

/** The variables dsh registers for prompt templates. */
export const PROMPT_VARIABLES: readonly string[] = ["model", "provider"];

const MAX_PROFILE_NAME = 40;
export const MAX_PROFILE_DESCRIPTION = 400;
export const MAX_PROMPT_TEXT = 20_000;
const MAX_ENV_VALUE = 4096;

/** Whether an agent's provider is this plugin's, with or without a model in it. */
export const isHarness = (provider: unknown): boolean => typeof provider === "string" && (provider === "paseo-harness" || provider.startsWith("paseo-harness/"));

/** How a profile's text joins the Global one: as it is, after it, or in its place. */
export type PromptMode = "inherit" | "append" | "replace";

export interface ProfilePromptPart {
  mode: PromptMode;
  /** Kept while the mode is `inherit`, so switching back restores it. */
  text: string;
}

/** The persona text before and after dsh's own guidance. */
export interface ProfilePrompt {
  prefix: ProfilePromptPart;
  suffix: ProfilePromptPart;
}

/** A Harness profile as the subagent tool and the composer name it. */
export interface ProfileChoice {
  id: string;
  name: string;
  /** What the profile is for; the `subagent` tool shows it to the model. */
  description: string;
}

const PROFILE_ID = /^[a-z0-9][a-z0-9-]{0,47}$/u;

/** Whether a value can name a profile's folder. IDs come from agents' options, so nothing else may reach a path. */
export const isProfileId = (id: unknown): id is string => typeof id === "string" && PROFILE_ID.test(id) && id !== GLOBAL_SCOPE;

/** Why a profile cannot take a display name, or undefined. */
export function profileNameProblem(name: string, others: readonly string[]): string | undefined {
  const trimmed = name.trim();
  if (trimmed === "") return "Enter a name.";
  if (trimmed.length > MAX_PROFILE_NAME) return `Use at most ${MAX_PROFILE_NAME} characters.`;
  if (/[\p{Cc}\p{Cf}]/u.test(trimmed)) return "Use visible characters only.";
  const key = trimmed.toLowerCase();
  if (key === GLOBAL_SCOPE) return '"Global" is the name of the settings every profile shares.';
  if (others.some((other) => other.trim().toLowerCase() === key)) return "Another profile has this name.";
  return undefined;
}

/** A folder-safe ID for a new profile, from its name and a random part. */
export function newProfileId(name: string, random: string, taken: ReadonlySet<string>): string {
  const base =
    name
      .normalize("NFKD")
      .replace(/\p{M}+/gu, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, "-")
      .replace(/^-+|-+$/gu, "")
      .slice(0, 28)
      .replace(/-+$/u, "") || "profile";
  let id = `${base}-${random}`;
  for (let n = 2; taken.has(id); n++) id = `${base}-${random}-${n}`;
  return id;
}

/** The persona text agents of a profile get. */
export function composePrompt(global: string, part: ProfilePromptPart): string {
  if (part.mode === "replace") return part.text;
  if (part.mode === "inherit" || part.text.trim() === "") return global;
  return global.trim() === "" ? part.text : `${global.trimEnd()}\n\n${part.text}`;
}

/** Why a profile cannot set an environment variable, or undefined. */
export function envProblem(name: string, value: string): string | undefined {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(name)) return "Use letters, digits, and underscores, not starting with a digit.";
  const upper = name.toUpperCase();
  if (upper === "DSH_HOME") return "DSH_HOME is the Harness Home, which every profile shares.";
  if (upper.startsWith("PASEO_")) return "Paseo sets the PASEO_ variables itself.";
  if (value.length > MAX_ENV_VALUE) return `Use at most ${MAX_ENV_VALUE.toLocaleString("en-US")} characters.`;
  if (/[\0\r\n]/u.test(value)) return "Use a single line.";
  return undefined;
}

/** Whether a variable's name suggests a secret, which this plain-text setting is not for. */
export const looksSecret = (name: string): boolean => /(?:^|_)(?:API_?KEY|KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?)$/iu.test(name);

/** Whether a Skill is used in a profile: its own choice, else the Global one, else yes. */
export const skillUsed = (name: string, profile: Readonly<Record<string, boolean>>, global: Readonly<Record<string, boolean>>): boolean =>
  profile[name] ?? global[name] ?? true;
