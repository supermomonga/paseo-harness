import { DEFAULT_PROFILE_ID, envProblem, GLOBAL_SCOPE, PROFILE_OPTION, type ProfilePrompt, type ProfilePromptPart } from "../../shared/profile-rules";
import type { Candidates, OperationQuestion, ProfileList, ProfileOperationInput, SkillState, Updates } from "../../shared/profiles";

/** What the composer's Harness profile control shows, and what a choice in it changes (ADR 65). */

/** The value that leaves the choice to the project, whose profile the daemon looks up as the agent is created. */
export const PROJECT_DEFAULT = "";

export interface ProfileControl {
  readonly value: string;
  readonly options: ReadonlyArray<{ value: string; label: string; description?: string }>;
  readonly disabled: boolean;
}

const describedOptions = (list: ProfileList) => list.profiles.map(({ id, name, description }) => ({ value: id, label: name, ...(description === "" ? {} : { description }) }));

/** The profile a project's agents get, as the daemon's hook decides it. */
export const profileOfProject = (list: ProfileList, projectId: string | null | undefined): string => {
  const chosen = projectId ? list.projects[projectId] : undefined;
  return list.profiles.some((profile) => profile.id === chosen) ? chosen! : DEFAULT_PROFILE_ID;
};

export function profileControl(
  list: ProfileList,
  composer: { context: "agent" | "draft" | "new-workspace"; options: Readonly<Record<string, unknown>> },
  /** The project of the New workspace screen. */
  projectId: string | null,
): ProfileControl {
  const options = describedOptions(list);
  const named = composer.options[PROFILE_OPTION];
  const chosen = options.some((option) => option.value === named) ? (named as string) : undefined;
  // An agent keeps the profile it was created with, and one whose profile is gone runs in `default`.
  if (composer.context === "agent") return { value: chosen ?? DEFAULT_PROFILE_ID, options, disabled: true };
  if (composer.context === "new-workspace") return { value: chosen ?? profileOfProject(list, projectId), options, disabled: false };
  // Paseo does not tell a draft's project, so it is not named here.
  return {
    value: chosen ?? PROJECT_DEFAULT,
    options: [{ value: PROJECT_DEFAULT, label: "Project default", description: "The Harness profile set for this project" }, ...options],
    disabled: false,
  };
}

/** The change of the agent's options for a choice; null leaves the profile to the project again. */
export const profileChoicePatch = (value: string): Record<string, string | null> => ({ [PROFILE_OPTION]: value === PROJECT_DEFAULT ? null : value });

// --- the Harness profiles tab ------------------------------------------------------------------------

export const scopeName = (list: ProfileList, scope: string): string => (scope === GLOBAL_SCOPE ? "Global" : (list.profiles.find((profile) => profile.id === scope)?.name ?? "This profile"));

const partSummary = (label: string, part: ProfilePromptPart): string =>
  part.mode === "inherit" || (part.mode === "append" && part.text.trim() === "") ? `${label} as in Global` : part.mode === "append" ? `${label} adds to Global` : part.text.trim() === "" ? `no ${label}` : `own ${label}`;

export const promptSummary = (prompt: ProfilePrompt): string => {
  const parts = [partSummary("prefix", prompt.prefix), partSummary("suffix", prompt.suffix)];
  return parts.every((part) => part.endsWith("as in Global")) ? "as in Global" : parts.join(" · ");
};

export interface EnvRow {
  readonly name: string;
  readonly value: string;
}

export const envRows = (env: Readonly<Record<string, string>>): EnvRow[] => Object.entries(env).map(([name, value]) => ({ name, value }));

/** The variables of the edited rows, or the problem of each row. Rows left empty are dropped. */
export function envFromRows(rows: readonly EnvRow[]): { env: Record<string, string>; problems: Array<string | undefined>; valid: boolean } {
  const env: Record<string, string> = {};
  const problems = rows.map(({ name, value }) => {
    const key = name.trim();
    if (key === "" && value === "") return undefined;
    const problem = envProblem(key, value) ?? (Object.hasOwn(env, key) ? "This variable is here twice." : undefined);
    if (problem === undefined) env[key] = value;
    return problem;
  });
  return { env, problems, valid: problems.every((problem) => problem === undefined) };
}

/** Whether an address led to one package that dsh installs as it is, so that there is nothing to choose. */
export const isPackage = (candidates: Candidates): boolean => candidates.skills.length === 0 && candidates.plugins.length === 1 && candidates.plugins[0]!.name === candidates.plugins[0]!.spec;

/** The change that adds the chosen candidates; a package's name is not known before its installation. */
export function addInput(scope: string, candidates: Candidates, chosen: ReadonlySet<string>): Extract<ProfileOperationInput, { kind: "add" }> {
  const all = isPackage(candidates);
  return {
    kind: "add",
    scope,
    plugins: candidates.plugins.filter((plugin) => all || chosen.has(`plugin:${plugin.name}`)).map(({ name, spec }) => (all ? { spec } : { name, spec })),
    skills: candidates.skills.filter((skill) => chosen.has(`skill:${skill.name}`)).map(({ name, source, local }) => ({ name, source, local })),
  };
}

/** The stopped change with the answer its question asked for. */
export function answered(input: ProfileOperationInput, question: OperationQuestion): ProfileOperationInput {
  if (input.kind !== "add" && input.kind !== "update-plugin") return input;
  switch (question.kind) {
    case "builds":
      return { ...input, approvedBuilds: [...new Set([...(input.approvedBuilds ?? []), ...question.packages])] };
    case "versions":
      return { ...input, approvedVersions: [...(input.approvedVersions ?? []), ...question.versions.map(({ plugin, runtime }) => ({ plugin, runtime }))] };
    case "move":
      return input.kind === "add" ? { ...input, move: true } : input;
  }
}

/** The updates still open after some were made. */
export const withoutUpdates = (updates: Updates, done: ProfileOperationInput): Updates => ({
  ...updates,
  plugins: updates.plugins.filter((plugin) => !(done.kind === "update-plugin" && done.name === plugin.name)),
  skills: updates.skills.filter((name) => !(done.kind === "update-skills" && done.names.includes(name))),
});

/** Where a plugin came from; a pinned repository with a short commit, and the plugin's folder in it. */
export function sourceText(source: string): string {
  const [, url, commit, path] = /^(?:git\+)?([^#]+)#([0-9a-f]{40})(?:&path:\/?(.*))?$/u.exec(source) ?? [];
  if (url === undefined || commit === undefined) return source;
  return `${url.replace(/\.git$/u, "")} at ${commit.slice(0, 7)}${path ? `, in ${path}` : ""}`;
}

const ORIGINS: Record<SkillState["origin"], string> = { store: "Installed from", local: "Linked from", home: "In", user: "In" };

/** The line under a Skill: what it is for, where it is from, and whether Global already gives it. */
export function skillHint(skill: SkillState, scope: string): string {
  const inherited = scope !== GLOBAL_SCOPE && skill.used.includes(GLOBAL_SCOPE);
  return [skill.description, `${ORIGINS[skill.origin]} ${skill.source}.${inherited ? " On in Global." : ""}`].filter((part) => part !== "").join("\n");
}

/** The Skills whose name or description has every word of the search. */
export function searchSkills(skills: readonly SkillState[], search: string): SkillState[] {
  const words = search.toLowerCase().split(/\s+/u).filter((word) => word !== "");
  return skills.filter((skill) => words.every((word) => `${skill.name} ${skill.description}`.toLowerCase().includes(word)));
}
