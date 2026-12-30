import { createHash, randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  DEFAULT_PROFILE_ID,
  envProblem,
  isProfileId,
  MAX_PROFILE_DESCRIPTION,
  MAX_PROMPT_TEXT,
  newProfileId,
  profileNameProblem,
  PROMPT_VARIABLES,
  type ProfileChoice,
  type ProfilePrompt,
  type ProfilePromptPart,
} from "../../shared/profile-rules.js";
import { templateIssue } from "../../shared/plugin-settings.js";
import { HarnessError } from "../errors.js";

/** What a Harness profile adds to Global besides its dsh plugins, which its folder holds (ADR 65). */
export interface ProfileDefinition {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly prompt: ProfilePrompt;
  /** Skills by name that this profile uses or leaves out against the Global choice. */
  readonly skills: Readonly<Record<string, boolean>>;
  /** Variables its agents' dsh processes start with. Stored as plain text. */
  readonly env: Readonly<Record<string, string>>;
}

export interface ProfilesState {
  /** Every profile, `default` first. */
  readonly profiles: readonly ProfileDefinition[];
  /** Skills by name that Global leaves out, for every profile that does not choose itself. */
  readonly globalSkills: Readonly<Record<string, boolean>>;
  /** The profile new agents of a Paseo project get, by project ID. A project without one gets `default`. */
  readonly projects: Readonly<Record<string, string>>;
  /** The names of deleted profiles, for agents that still name one. */
  readonly removed: Readonly<Record<string, string>>;
  /** Skills linked from a folder of the user's, by Skill name. */
  readonly localSkills: Readonly<Record<string, string>>;
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] extends readonly (infer U)[] ? U[] : T[K] };
export type ProfilesDraft = Mutable<ProfilesState>;

const inherit = (): ProfilePromptPart => ({ mode: "inherit", text: "" });
export const emptyPrompt = (): ProfilePrompt => ({ prefix: inherit(), suffix: inherit() });
export const defaultProfile = (): ProfileDefinition => ({ id: DEFAULT_PROFILE_ID, name: DEFAULT_PROFILE_ID, description: "", prompt: emptyPrompt(), skills: {}, env: {} });

export const profilesFile = (home: string): string => join(home, "harness-profiles.json");

const record = (value: unknown): Record<string, unknown> => (value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const pick = <T>(value: unknown, keep: (entry: unknown, key: string) => entry is T): Record<string, T> =>
  Object.fromEntries(Object.entries(record(value)).filter((entry): entry is [string, T] => keep(entry[1], entry[0])));
const isText = (value: unknown): value is string => typeof value === "string";
const isFlag = (value: unknown): value is boolean => typeof value === "boolean";

function promptPart(value: unknown): ProfilePromptPart {
  const { mode, text } = record(value);
  return { mode: mode === "append" || mode === "replace" ? mode : "inherit", text: isText(text) ? text : "" };
}

/** Reads the stored file, keeping only what the current release understands. */
function parse(text: string): ProfilesState {
  const root = record(JSON.parse(text));
  const profiles: ProfileDefinition[] = [];
  for (const entry of Array.isArray(root.profiles) ? root.profiles : []) {
    const { id, name, description, prompt, skills, env } = record(entry);
    if (!isProfileId(id) || profiles.some((known) => known.id === id)) continue;
    profiles.push({
      id,
      name: id === DEFAULT_PROFILE_ID ? DEFAULT_PROFILE_ID : isText(name) && name.trim() !== "" ? name : id,
      description: isText(description) ? description : "",
      prompt: { prefix: promptPart(record(prompt).prefix), suffix: promptPart(record(prompt).suffix) },
      skills: pick(skills, isFlag),
      env: pick(env, (value, key): value is string => isText(value) && envProblem(key, value) === undefined),
    });
  }
  const known = profiles.find((profile) => profile.id === DEFAULT_PROFILE_ID) ?? defaultProfile();
  const ids = new Set([DEFAULT_PROFILE_ID, ...profiles.map((profile) => profile.id)]);
  return {
    profiles: [known, ...profiles.filter((profile) => profile.id !== DEFAULT_PROFILE_ID)],
    globalSkills: pick(root.globalSkills, isFlag),
    projects: pick(root.projects, (value): value is string => isText(value) && ids.has(value)),
    removed: pick(root.removed, isText),
    localSkills: pick(root.localSkills, isText),
  };
}

const empty = (): ProfilesState => ({ profiles: [defaultProfile()], globalSkills: {}, projects: {}, removed: {}, localSkills: {} });

/** A fingerprint of one profile, for refusing writes from a stale screen. */
export const profileVersion = (profile: ProfileDefinition): string => createHash("sha256").update(JSON.stringify(profile)).digest("hex").slice(0, 16);

export const profileChoice = ({ id, name, description }: ProfileDefinition): ProfileChoice => ({ id, name, description });

export interface ProfileChanges {
  name?: string | undefined;
  description?: string | undefined;
  prompt?: ProfilePrompt | undefined;
  env?: Record<string, string> | undefined;
}

/**
 * The Harness profiles of a Harness Home, in one file beside dsh's own. The settings screen edits
 * it; sessions read it as they open. Changes take turns, and each replaces the file whole.
 */
export class ProfileStore {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<(state: ProfilesState) => void>();

  constructor(readonly home: string) {}

  async read(): Promise<ProfilesState> {
    let text: string;
    try {
      text = await readFile(profilesFile(this.home), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return empty();
      throw error;
    }
    try {
      return parse(text);
    } catch (error) {
      throw new HarnessError("PROFILES_UNREADABLE", `${profilesFile(this.home)} is not valid JSON. Correct it, or move it away to start with the default profile only.`, { cause: error });
    }
  }

  /** Changes the state and tells the listeners. The change may throw to refuse. */
  update<T>(change: (draft: ProfilesDraft) => T | Promise<T>): Promise<T> {
    const next = this.queue.then(async () => {
      const draft = structuredClone(await this.read()) as ProfilesDraft;
      const result = await change(draft);
      await this.write(draft);
      for (const listener of this.listeners) listener(draft);
      return result;
    });
    this.queue = next.catch(() => {});
    return next;
  }

  subscribe(listener: (state: ProfilesState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private async write(state: ProfilesState): Promise<void> {
    const path = profilesFile(this.home);
    await mkdir(dirname(path), { recursive: true });
    const staging = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    try {
      // Environment variables may be private to the user, so only their account reads the file.
      await writeFile(staging, `${JSON.stringify({ version: 1, ...state }, null, 2)}\n`, { mode: 0o600 });
      await chmod(staging, 0o600);
      await rename(staging, path);
    } finally {
      await rm(staging, { force: true });
    }
  }

  /** Adds a profile, empty or with another one's choices. Its folder is the caller's. */
  create(name: string, description: string, from?: string): Promise<ProfileDefinition> {
    return this.update((draft) => {
      const problem = profileNameProblem(name, draft.profiles.map((profile) => profile.name));
      if (problem !== undefined) throw new HarnessError("PROFILE_NAME", problem);
      const source = from === undefined ? defaultProfile() : required(draft, from);
      const taken = new Set([...draft.profiles.map((profile) => profile.id), ...Object.keys(draft.removed)]);
      const profile: ProfileDefinition = {
        ...structuredClone(source),
        id: newProfileId(name, randomBytes(2).toString("hex"), taken),
        name: name.trim(),
        description: checkedDescription(description),
      };
      draft.profiles.push(profile);
      return profile;
    });
  }

  /** Changes what a profile holds. Refuses a write from a screen that read older settings. */
  edit(id: string, changes: ProfileChanges, version: string): Promise<ProfileDefinition> {
    return this.update((draft) => {
      const current = required(draft, id);
      if (profileVersion(current) !== version)
        throw new HarnessError("PROFILE_CONFLICT", "This profile changed after the screen loaded it. Reload and try again.");
      const next = { ...current } as Mutable<ProfileDefinition>;
      if (changes.name !== undefined && changes.name.trim() !== current.name) {
        if (id === DEFAULT_PROFILE_ID) throw new HarnessError("PROFILE_DEFAULT", "The default profile keeps its name.");
        const problem = profileNameProblem(changes.name, draft.profiles.filter((other) => other.id !== id).map((other) => other.name));
        if (problem !== undefined) throw new HarnessError("PROFILE_NAME", problem);
        next.name = changes.name.trim();
      }
      if (changes.description !== undefined) next.description = checkedDescription(changes.description);
      if (changes.prompt !== undefined) {
        for (const [label, part] of [["prefix", changes.prompt.prefix], ["suffix", changes.prompt.suffix]] as const) {
          if (part.text.length > MAX_PROMPT_TEXT) throw new HarnessError("PROFILE_PROMPT", `The persona ${label} is longer than ${MAX_PROMPT_TEXT.toLocaleString("en-US")} characters.`);
          const issue = part.mode === "inherit" ? undefined : templateIssue(part.text, PROMPT_VARIABLES);
          if (issue !== undefined) throw new HarnessError("PROFILE_PROMPT", `Persona ${label}: ${issue}`);
        }
        next.prompt = changes.prompt;
      }
      if (changes.env !== undefined) {
        for (const [name, value] of Object.entries(changes.env)) {
          const problem = envProblem(name, value);
          if (problem !== undefined) throw new HarnessError("PROFILE_ENV", `${name || "Variable"}: ${problem}`);
        }
        next.env = changes.env;
      }
      draft.profiles = draft.profiles.map((profile) => (profile.id === id ? next : profile));
      return next;
    });
  }

  /** Forgets a profile, keeping its name for the agents that still name it. */
  remove(id: string): Promise<ProfileDefinition> {
    return this.update((draft) => {
      if (id === DEFAULT_PROFILE_ID) throw new HarnessError("PROFILE_DEFAULT", "The default profile cannot be deleted.");
      const profile = required(draft, id);
      draft.profiles = draft.profiles.filter((other) => other.id !== id);
      draft.projects = Object.fromEntries(Object.entries(draft.projects).filter(([, target]) => target !== id));
      draft.removed = { ...draft.removed, [id]: profile.name };
      return profile;
    });
  }

  /** Takes back a profile whose folder could not be made, as if it had never been. */
  discard(id: string): Promise<void> {
    return this.update((draft) => {
      if (id !== DEFAULT_PROFILE_ID) draft.profiles = draft.profiles.filter((profile) => profile.id !== id);
    });
  }

  /** Sets the profile new agents of a project get; null returns the project to `default`. */
  setProject(projectId: string, profileId: string | null): Promise<void> {
    return this.update((draft) => {
      const { [projectId]: _previous, ...others } = draft.projects;
      if (profileId !== null) required(draft, profileId);
      draft.projects = profileId === null || profileId === DEFAULT_PROFILE_ID ? others : { ...others, [projectId]: profileId };
    });
  }
}

function checkedDescription(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length > MAX_PROFILE_DESCRIPTION) throw new HarnessError("PROFILE_DESCRIPTION", `Use at most ${MAX_PROFILE_DESCRIPTION} characters for the description.`);
  return trimmed;
}

export function required(state: Pick<ProfilesState, "profiles">, id: string): ProfileDefinition {
  const profile = state.profiles.find((candidate) => candidate.id === id);
  if (profile === undefined) throw new HarnessError("PROFILE_NOT_FOUND", "This Harness profile no longer exists. Reload the screen.");
  return profile;
}
