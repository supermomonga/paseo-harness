import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import type { Candidates } from "../../shared/profiles.js";
import { HarnessError } from "../errors.js";
import { failureText, runCommand } from "./command.js";
import { readJson } from "./files.js";
import { readSkill } from "./skills.js";

/** What an address the user typed leads to (ADR 66). */
export type Address =
  /** A folder on this computer. */
  | { readonly kind: "folder"; readonly path: string }
  /** A Git repository, as `git clone` takes it, with a branch, tag, or commit. */
  | { readonly kind: "repository"; readonly url: string; readonly ref?: string }
  /** A package dsh installs as it is: an npm name with an optional version, or a tarball. */
  | { readonly kind: "package"; readonly spec: string };

const NPM_NAME = /^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*(?:@[^\s:/#]+)?$/iu;
const OWNER_REPO = /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+$/u;
const REF = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/u;

const refused = (message: string) => new HarnessError("ADDRESS", message);

/**
 * Reads an address. Only the forms below reach `git` or pnpm, because Git runs commands for some
 * others, such as `ext::`, and both read a leading hyphen as an option.
 */
export function parseAddress(input: string, home: string = homedir()): Address {
  const text = input.trim();
  if (text === "") throw refused("Enter an npm package, a repository, or a folder.");
  if (text.startsWith("-") || /[\p{Cc}]/u.test(text)) throw refused("This is not an address.");
  if (text === "~" || text.startsWith("~/")) return { kind: "folder", path: join(home, text.slice(1)) };
  if (isAbsolute(text)) return /\.(?:tgz|tar\.gz)$/iu.test(text) ? { kind: "package", spec: text } : { kind: "folder", path: text };
  if (/^https?:\/\/\S+\.(?:tgz|tar\.gz)(?:[?#]\S*)?$/iu.test(text)) return { kind: "package", spec: text };
  const [address, fragment] = splitOnce(text.replace(/^git\+/u, "").replace(/^github:/u, ""), "#");
  if (fragment !== undefined && !REF.test(fragment)) throw refused("After #, give a branch, a tag, or a commit.");
  const ref = fragment === undefined ? {} : { ref: fragment };
  if (OWNER_REPO.test(address)) return { kind: "repository", url: `https://github.com/${address.replace(/\.git$/u, "")}.git`, ...ref };
  if (/^(?:https?|ssh|file):\/\//iu.test(address)) return repositoryUrl(address, ref);
  if (/^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[^\s-][^\s]*$/u.test(address)) return { kind: "repository", url: address, ...ref };
  if (NPM_NAME.test(text)) return { kind: "package", spec: text };
  throw refused("Give an npm package, a repository such as owner/repo or https://…, a tarball's URL, or a folder's absolute path.");
}

function splitOnce(text: string, separator: string): [string, string | undefined] {
  const at = text.indexOf(separator);
  return at < 0 ? [text, undefined] : [text.slice(0, at), text.slice(at + 1)];
}

function repositoryUrl(address: string, ref: { ref?: string }): Address {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw refused("This is not a URL.");
  }
  if (url.hostname.startsWith("-")) throw refused("This is not an address.");
  url.hash = "";
  url.search = "";
  // A page of a GitHub repository stands for the repository, and its branch when the page names one.
  const page = url.hostname === "github.com" ? /^\/([^/]+)\/([^/]+?)(?:\.git)?(?:\/(?:tree|blob|commit)\/([^/]+)(?:\/.*)?|\/.*)?$/u.exec(url.pathname) : null;
  if (page === null) return { kind: "repository", url: url.href.replace(/\/$/u, ""), ...ref };
  const branch = ref.ref ?? page[3];
  return { kind: "repository", url: `https://github.com/${page[1]}/${page[2]}.git`, ...(branch !== undefined && REF.test(branch) ? { ref: branch } : {}) };
}

const git = async (args: readonly string[], cwd: string, env: NodeJS.ProcessEnv, signal: AbortSignal | undefined, timeoutMs = 120_000): Promise<string> => {
  // No prompts: nobody could answer one, and a wait would hold the settings screen.
  const environment = { GIT_SSH_COMMAND: "ssh -oBatchMode=yes", ...env, GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: "https:http:ssh:file" };
  const result = await runCommand("git", args, { cwd, env: environment, timeoutMs, signal });
  if (result.code !== 0) throw new HarnessError("GIT_FAILED", `Git could not read the repository:\n${failureText(result)}`);
  return result.stdout.trim();
};

/** The commit a repository's branch, tag, or default branch names now. */
export async function remoteCommit(url: string, env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<string> {
  const line = (await git(["ls-remote", "--", url, "HEAD"], tmpdir(), env, signal)).split("\n", 1)[0] ?? "";
  const commit = /^[0-9a-f]{40}/u.exec(line)?.[0];
  if (commit === undefined) throw new HarnessError("GIT_FAILED", `Git found no commit in ${url}.`);
  return commit;
}

/** Checks a repository out into a temporary folder for the time of `task`. */
export async function withCheckout<T>(url: string, ref: string | undefined, env: NodeJS.ProcessEnv, task: (directory: string, commit: string) => Promise<T>, signal?: AbortSignal): Promise<T> {
  const root = await mkdtemp(join(tmpdir(), "paseo-harness-repo-"));
  try {
    const directory = join(root, "repo");
    await git(["init", "-q", "--", directory], root, env, signal);
    // A fetch takes a commit as well as a branch or tag, which a shallow clone does not.
    await git(["fetch", "-q", "--depth", "1", "--no-tags", "--", url, ref ?? "HEAD"], directory, env, signal);
    await git(["checkout", "-q", "--detach", "FETCH_HEAD"], directory, { ...env, GIT_LFS_SKIP_SMUDGE: "1" }, signal);
    return await task(directory, await git(["rev-parse", "HEAD"], directory, env, signal));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** The dsh spec that pins a repository's commit, and a folder in it. */
export function pinnedSpec(url: string, commit: string, path: string): string {
  const address = /^[^/]+@[^/]+:/u.test(url) ? `ssh://${url.replace(":", "/")}` : url;
  return `git+${address}#${commit}${path === "" ? "" : `&path:/${path}`}`;
}

/** The repository, commit, and folder of a spec from `pinnedSpec`, or undefined for another kind. */
export function parsePinned(spec: string): { url: string; commit: string; path: string } | undefined {
  const [address, fragment] = splitOnce(spec, "#");
  const parts = fragment?.split("&") ?? [];
  const commit = parts[0];
  if (commit === undefined || !/^[0-9a-f]{40}$/u.test(commit)) return undefined;
  const path = parts.find((part) => part.startsWith("path:"))?.slice("path:".length).replace(/^\/+/u, "") ?? "";
  if (address.startsWith("github:")) return { url: `https://github.com/${address.slice("github:".length)}.git`, commit, path };
  return address.startsWith("git+") ? { url: address.slice("git+".length), commit, path } : undefined;
}

export interface FoundPlugin {
  readonly name: string;
  readonly version?: string;
  readonly description: string;
  /** Its folder, relative to the one that was read. */
  readonly path: string;
}
export interface FoundSkillFolder {
  readonly name: string;
  readonly description: string;
  readonly path: string;
}

const MAX_DEPTH = 6;
const SKIPPED = new Set(["node_modules", "dist", "build", "coverage"]);

/** The dsh plugin in a folder: a package whose manifest names a dsh bundle. */
export async function readPlugin(directory: string): Promise<Omit<FoundPlugin, "path"> | undefined> {
  const manifest = await readJson(join(directory, "package.json"));
  if (typeof manifest?.name !== "string" || typeof (manifest.dsh as { bundle?: unknown } | undefined)?.bundle !== "object") return undefined;
  return { name: manifest.name, ...(typeof manifest.version === "string" ? { version: manifest.version } : {}), description: typeof manifest.description === "string" ? manifest.description : "" };
}

/** Finds the dsh plugins and Skills in a folder. A plugin's own Skills come with it, so they are not listed again. */
export async function scanFolder(root: string): Promise<{ plugins: FoundPlugin[]; skills: FoundSkillFolder[] }> {
  const plugins: FoundPlugin[] = [];
  const skills: FoundSkillFolder[] = [];
  const visit = async (directory: string, depth: number): Promise<void> => {
    const path = relative(root, directory).split(sep).join("/");
    const plugin = await readPlugin(directory);
    if (plugin !== undefined) plugins.push({ ...plugin, path });
    // A plugin at the root may share its repository with Skills of their own.
    if (plugin !== undefined && depth > 0) return;
    const skill = await readSkill(directory);
    if (skill !== undefined) {
      skills.push({ ...skill, path });
      return;
    }
    if (depth >= MAX_DEPTH) return;
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name)))
      if (entry.isDirectory() && !SKIPPED.has(entry.name) && (!entry.name.startsWith(".") || [".agents", ".claude"].includes(entry.name))) await visit(join(directory, entry.name), depth + 1);
  };
  await visit(root, 0);
  // Repositories often hold one Skill twice, for different agents; the first copy stands for both.
  const seen = new Set<string>();
  return { plugins, skills: skills.filter(({ name }) => !seen.has(name) && seen.add(name)) };
}

/** Lists what an address offers. A package dsh installs as it is comes back as its only plugin. */
export async function inspectAddress(input: string, env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<Candidates> {
  const address = parseAddress(input);
  if (address.kind === "package") return { source: address.spec, plugins: [{ name: address.spec, description: "", spec: address.spec, path: "" }], skills: [] };
  if (address.kind === "folder") {
    if (!(await stat(address.path).catch(() => undefined))?.isDirectory()) throw refused(`There is no folder at ${address.path}.`);
    const found = await scanFolder(address.path);
    const at = (path: string) => (path === "" ? address.path : join(address.path, ...path.split("/")));
    return {
      source: address.path,
      plugins: found.plugins.map((plugin) => ({ ...plugin, spec: at(plugin.path) })),
      skills: found.skills.map((skill) => ({ ...skill, name: skill.path === "" ? skill.name : basename(at(skill.path)), source: at(skill.path), local: true })),
    };
  }
  return withCheckout(
    address.url,
    address.ref,
    env,
    async (directory, commit) => {
      const found = await scanFolder(directory);
      const skillSource = address.ref === undefined ? address.url : `${address.url}#${address.ref}`;
      return {
        source: `${address.url} at ${commit.slice(0, 7)}`,
        plugins: found.plugins.map((plugin) => ({ ...plugin, spec: pinnedSpec(address.url, commit, plugin.path) })),
        skills: found.skills.map((skill) => ({ ...skill, source: skillSource, local: false })),
      };
    },
    signal,
  );
}
