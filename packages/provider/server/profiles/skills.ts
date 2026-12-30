import { lstat, mkdir, readdir, readFile, readlink, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { GLOBAL_SCOPE, skillUsed } from "../../shared/profile-rules.js";
import type { SkillState } from "../../shared/profiles.js";
import { HarnessError } from "../errors.js";
import type { Tools } from "../runtime/tools.js";
import { failureText, runCommand } from "./command.js";
import { linkDirectory, readJson, skillsDirectory } from "./files.js";
import type { ProfilesDraft, ProfilesState, ProfileStore } from "./store.js";

/**
 * The Skills of Global and the Harness profiles (ADR 66). The `skills` CLI keeps one copy of each
 * installed Skill in a store of its own inside the Harness Home; Global and the profiles use it
 * through links in the folders dsh reads. A Skill from a folder of the user's is linked straight to
 * that folder. Skills that every profile reads anyway are left out by name instead (overlay.ts).
 */

const SKILL_TIMEOUT_MS = 180_000;
/** A name that is one path segment, so that it cannot leave the Skills folders. */
const SKILL_NAME = /^[\p{L}\p{N}][\p{L}\p{N}._ -]{0,127}$/u;

export const storeRoot = (home: string): string => join(home, "skills-store");
const storeSkills = (home: string): string => join(storeRoot(home), ".agents", "skills");

export interface SkillHeader {
  readonly name: string;
  readonly description: string;
}

/** The name and description of a SKILL.md, from the plain and block forms of its front matter. */
export function skillHeader(text: string): SkillHeader | undefined {
  const lines = text.replace(/^\uFEFF/u, "").split(/\r?\n/u);
  if (lines[0]?.trim() !== "---") return undefined;
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  if (end < 0) return undefined;
  const front = lines.slice(1, end);
  const field = (key: string): string => {
    const at = front.findIndex((line) => line.startsWith(`${key}:`));
    if (at < 0) return "";
    const first = front[at]!.slice(key.length + 1).trim();
    const rest: string[] = [];
    for (const line of front.slice(at + 1)) {
      if (line.trim() !== "" && !/^\s/u.test(line)) break;
      rest.push(line.trim());
    }
    if (/^[|>][+-]?\d*$/u.test(first)) return rest.join(" ").trim();
    const value = [first, ...rest].join(" ").trim();
    if (value.startsWith('"') && value.endsWith('"') && value.length > 1) {
      try {
        return String(JSON.parse(value));
      } catch {
        return value.slice(1, -1);
      }
    }
    return value.startsWith("'") && value.endsWith("'") && value.length > 1 ? value.slice(1, -1).replaceAll("''", "'") : value;
  };
  const name = field("name");
  return name === "" ? undefined : { name, description: field("description") };
}

export const readSkill = async (directory: string): Promise<SkillHeader | undefined> => {
  const text = await readFile(join(directory, "SKILL.md"), "utf8").catch(() => undefined);
  if (text === undefined) return undefined;
  // dsh takes the folder's name for a Skill that names itself nowhere.
  return skillHeader(text) ?? { name: basename(directory), description: "" };
};

interface FoundSkill extends SkillHeader {
  readonly origin: SkillState["origin"];
  readonly source: string;
  /** The folder with the Skill, which links point to. */
  readonly path: string;
  /** Whether every profile reads it without a link of its own. */
  readonly shared: boolean;
}

const folders = async (directory: string): Promise<string[]> =>
  (await readdir(directory, { withFileTypes: true }).catch(() => [])).filter((entry) => entry.isDirectory() || entry.isSymbolicLink()).map((entry) => entry.name);

/** The folder a link in a Skills folder names, or undefined when the entry is not a link. */
async function linkTarget(path: string): Promise<string | undefined> {
  const info = await lstat(path).catch(() => undefined);
  return info?.isSymbolicLink() ? resolve(dirname(path), await readlink(path)) : undefined;
}

/** Whether a scope's Skills folder links to a Skill. */
const isLinked = async (home: string, scope: string, skill: Pick<FoundSkill, "name" | "path">): Promise<boolean> =>
  (await linkTarget(join(skillsDirectory(home, scope), skill.name))) === resolve(skill.path);

/** Every Skill the tab lists, once per name: installed ones first, then the ones the user already had. */
async function findSkills(home: string, state: ProfilesState, userHome: string): Promise<FoundSkill[]> {
  const found = new Map<string, FoundSkill>();
  const add = (skill: FoundSkill) => {
    if (!found.has(skill.name)) found.set(skill.name, skill);
  };
  const lock = ((await readJson(join(storeRoot(home), "skills-lock.json")))?.skills ?? {}) as Record<string, { source?: unknown } | undefined>;
  for (const entry of await folders(storeSkills(home))) {
    const path = join(storeSkills(home), entry);
    const header = await readSkill(path);
    if (header === undefined) continue;
    const source = lock[entry]?.source;
    add({ ...header, name: entry, origin: "store", source: typeof source === "string" ? source : path, path, shared: false });
  }
  for (const [name, path] of Object.entries(state.localSkills)) {
    const header = await readSkill(path);
    add({ name, description: header?.description ?? "The folder has no SKILL.md any more.", origin: "local", source: path, path, shared: false });
  }
  for (const [origin, directory] of [["home", join(home, "skills")], ["user", join(userHome, ".agents", "skills")]] as const)
    for (const entry of await folders(directory)) {
      const path = join(directory, entry);
      const target = await linkTarget(path);
      // Links this module made stand for the Skills above.
      if (origin === "home" && target !== undefined && [...found.values()].some((skill) => resolve(skill.path) === target)) continue;
      const header = await readSkill(path);
      if (header !== undefined) add({ ...header, origin, source: path, path, shared: true });
    }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export class SkillLibrary {
  constructor(
    private readonly store: ProfileStore,
    private readonly userHome: string = homedir(),
  ) {}

  private get home(): string {
    return this.store.home;
  }

  async list(): Promise<SkillState[]> {
    const state = await this.store.read();
    const skills = await findSkills(this.home, state, this.userHome);
    return Promise.all(
      skills.map(async (skill) => {
        const inherited = skill.shared || (await isLinked(this.home, GLOBAL_SCOPE, skill));
        const used = inherited && skillUsed(skill.name, {}, state.globalSkills) ? [GLOBAL_SCOPE] : [];
        for (const profile of state.profiles) {
          const available = inherited || (await isLinked(this.home, profile.id, skill));
          if (available && skillUsed(skill.name, profile.skills, state.globalSkills)) used.push(profile.id);
        }
        return { name: skill.name, description: skill.description, origin: skill.origin, source: skill.source, used };
      }),
    );
  }

  /** Turns a Skill on or off for a scope: by its link where it needs one, else by name. */
  async use(scope: string, name: string, used: boolean): Promise<void> {
    await this.store.update(async (draft) => {
      const skill = (await findSkills(this.home, draft, this.userHome)).find((candidate) => candidate.name === name);
      if (skill === undefined) throw new HarnessError("SKILL_NOT_FOUND", `There is no Skill "${name}" any more. Reload the screen.`);
      await this.apply(draft, scope, skill, used);
    });
  }

  private async apply(draft: ProfilesDraft, scope: string, skill: FoundSkill, used: boolean): Promise<void> {
    const link = join(skillsDirectory(this.home, scope), skill.name);
    if (scope === GLOBAL_SCOPE) {
      const { [skill.name]: _previous, ...others } = draft.globalSkills;
      draft.globalSkills = skill.shared && !used ? { ...others, [skill.name]: false } : others;
      if (!skill.shared) await (used ? linkDirectory(skill.path, link) : unlink(link, skill.path));
      return;
    }
    const inherited = skill.shared || (await isLinked(this.home, GLOBAL_SCOPE, skill));
    const globallyUsed = skillUsed(skill.name, {}, draft.globalSkills);
    let found = false;
    draft.profiles = draft.profiles.map((profile) => {
      if (profile.id !== scope) return profile;
      found = true;
      const { [skill.name]: _previous, ...others } = profile.skills;
      // A choice is kept only where it differs from what the profile inherits.
      return { ...profile, skills: inherited && used !== globallyUsed ? { ...others, [skill.name]: used } : others };
    });
    if (!found) throw new HarnessError("PROFILE_NOT_FOUND", "This Harness profile no longer exists. Reload the screen.");
    if (used && !inherited) await linkDirectory(skill.path, link);
    else await unlink(link, skill.path);
  }

  /** Refuses a Skill whose name another one has, because dsh would use only one of the two. */
  private async requireFree(name: string, source: string): Promise<void> {
    if (!SKILL_NAME.test(name)) throw new HarnessError("SKILL_NAME", `"${name}" cannot name a Skill's folder.`);
    const known = (await findSkills(this.home, await this.store.read(), this.userHome)).find((skill) => skill.name === name);
    if (known !== undefined && !sameSource(known.source, source))
      throw new HarnessError("SKILL_EXISTS", `A Skill named "${name}" is already here, from ${known.source}. Remove it first, or turn that one on.`);
  }

  /** Links a Skill in a folder of the user's into a scope; edits there take effect directly. */
  async addLocal(scope: string, name: string, path: string): Promise<void> {
    if (!isAbsolute(path)) throw new HarnessError("SKILL_PATH", "Give the Skill's folder as an absolute path.");
    await this.requireFree(name, path);
    if ((await readSkill(path)) === undefined) throw new HarnessError("SKILL_PATH", `${path} has no SKILL.md.`);
    await this.store.update((draft) => {
      draft.localSkills = { ...draft.localSkills, [name]: path };
    });
    await this.use(scope, name, true);
  }

  /** Installs Skills of one repository into the store, and turns them on for a scope. */
  async install(scope: string, source: string, names: readonly string[], run: SkillsRun): Promise<void> {
    if (source.startsWith("-")) throw new HarnessError("SKILL_SOURCE", "This is not a repository address.");
    for (const name of names) await this.requireFree(name, source);
    await this.cli(["add", source, "-a", "universal", "--full-depth", "--skill", ...names, "-y"], run);
    const stored = new Set(await folders(storeSkills(this.home)));
    const missing = names.filter((name) => !stored.has(name));
    if (missing.length > 0) throw new HarnessError("SKILL_NOT_INSTALLED", `The skills CLI did not install ${missing.join(", ")}.`);
    for (const name of names) await this.use(scope, name, true);
  }

  /** The stored Skills with a newer version. */
  async outdated(run: SkillsRun): Promise<string[]> {
    if ((await folders(storeSkills(this.home))).length === 0) return [];
    // The CLI exits with 1 when there are updates.
    const result = await this.cli(["check", "-p", "--json"], run, [0, 1]);
    return updatable(result);
  }

  async update(names: readonly string[], run: SkillsRun): Promise<void> {
    const stored = new Set(await folders(storeSkills(this.home)));
    for (const name of names) {
      if (!stored.has(name)) throw new HarnessError("SKILL_NOT_FOUND", `"${name}" was not installed by Paseo Harness.`);
      await this.cli(["update", name, "-p", "-y", "--json"], run);
    }
  }

  /** Takes a Skill out of every scope and, when the plugin installed it, out of the store. */
  async remove(name: string, run: () => SkillsRun): Promise<void> {
    const skill = (await findSkills(this.home, await this.store.read(), this.userHome)).find((candidate) => candidate.name === name);
    if (skill === undefined) return;
    if (skill.shared) throw new HarnessError("SKILL_SHARED", `"${name}" is in ${skill.path}, which Paseo Harness does not manage. Turn it off instead, or delete the folder yourself.`);
    await this.store.update(async (draft) => {
      for (const scope of [GLOBAL_SCOPE, ...draft.profiles.map((profile) => profile.id)]) await unlink(join(skillsDirectory(this.home, scope), name), skill.path);
      const without = <T>(record: Readonly<Record<string, T>>): Record<string, T> => Object.fromEntries(Object.entries(record).filter(([key]) => key !== name));
      draft.globalSkills = without(draft.globalSkills);
      draft.localSkills = without(draft.localSkills);
      draft.profiles = draft.profiles.map((profile) => ({ ...profile, skills: without(profile.skills) }));
    });
    if (skill.origin === "store") await this.cli(["remove", name, "-y", "--json"], run());
  }

  private async cli(args: readonly string[], run: SkillsRun, accepted: readonly number[] = [0]): Promise<string> {
    await mkdir(storeRoot(this.home), { recursive: true });
    const result = await runCommand(run.node, [run.tools.skillsCli, ...args], {
      cwd: storeRoot(this.home),
      env: { ...run.env, DISABLE_TELEMETRY: "1", DO_NOT_TRACK: "1", SKILLS_NO_CONFIG: "1", NO_COLOR: "1", CI: "" },
      timeoutMs: SKILL_TIMEOUT_MS,
      signal: run.signal,
    });
    if (result.code === null || !accepted.includes(result.code)) throw new HarnessError("SKILLS_FAILED", `The skills CLI failed:\n${failureText(result)}`);
    return result.stdout;
  }
}

/** How to run the `skills` CLI. */
export interface SkillsRun {
  readonly tools: Tools;
  readonly node: string;
  readonly env: NodeJS.ProcessEnv;
  readonly signal?: AbortSignal | undefined;
}

/** Removes a scope's link to a Skill, and nothing else that may be there. */
async function unlink(link: string, target: string): Promise<void> {
  if ((await linkTarget(link)) === resolve(target)) await rm(link);
}

/** Whether two addresses name one repository or folder: the CLI shortens a GitHub address to `owner/repo`. */
export function sameSource(a: string, b: string): boolean {
  const key = (source: string) =>
    source
      .replace(/^git\+/u, "")
      .replace(/^(?:https?:\/\/|ssh:\/\/git@|git@)github\.com[/:]/iu, "")
      .replace(/\.git$/u, "")
      .replace(/\/+$/u, "")
      .toLowerCase();
  return key(a) === key(b);
}

/** The names the CLI's `check --json` reports an update for, from the list after its progress lines. */
export function updatable(output: string): string[] {
  const start = output.search(/^\[/mu);
  if (start < 0) return [];
  const entries = JSON.parse(output.slice(start)) as Array<{ name?: unknown; status?: unknown }>;
  return entries.flatMap(({ name, status }) => (status === "outdated" && typeof name === "string" ? [name] : []));
}
