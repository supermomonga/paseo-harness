import { cp, lstat, mkdir, readdir, readFile, readlink, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { dirname, join, resolve, sep } from "node:path";
import { GLOBAL_SCOPE } from "../../shared/profile-rules.js";
import { HarnessError } from "../errors.js";
import { BUNDLE_NAME } from "../generated/bundle-files.js";
import { PROFILE_NAME } from "../protocol.js";

/**
 * The dsh profile folders behind Global and each Harness profile (ADR 65). Global is the
 * `paseo-harness` dsh profile, whose patch file holds the shared settings. Every Harness profile is
 * a dsh profile of its own that lists Global's bundles before its own and finds them through
 * `profiles/node_modules`, a link to Global's packages.
 */

export const BASE_BUNDLE = "@deepseek-ai/dsh-base";
const MARKER = ".paseo-harness.json";
const COMPATIBILITY = "compatibility.json";
export const WORKSPACE_YAML = "packages:\n  - .\nnodeLinker: hoisted\nautoInstallPeers: false\n";

/** The dsh profile name of a scope: Global's, or a Harness profile's. */
export const dshProfileName = (scope: string): string => (scope === GLOBAL_SCOPE ? PROFILE_NAME : `${PROFILE_NAME}-${scope}`);
export const scopeDirectory = (home: string, scope: string): string => join(home, "profiles", dshProfileName(scope));
export const patchFile = (home: string, scope: string): string => join(scopeDirectory(home, scope), "cordis.patch.yml");
/** The layer the plugin writes for a profile: its system prompt and Skills over Global's settings. */
export const overlayFile = (home: string, id: string): string => join(scopeDirectory(home, id), "paseo-harness.patch.yml");
/** Where a scope's Skills are linked. dsh reads the Harness Home's `skills` for every profile. */
export const skillsDirectory = (home: string, scope: string): string => (scope === GLOBAL_SCOPE ? join(home, "skills") : join(scopeDirectory(home, scope), "skills"));

export async function readJson(path: string): Promise<Record<string, unknown> | undefined> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** Replaces a file only when its contents change, so running agents reload only for a real change. */
export async function writeIfChanged(path: string, contents: string): Promise<boolean> {
  if ((await readFile(path, "utf8").catch(() => undefined)) === contents) return false;
  await mkdir(dirname(path), { recursive: true });
  const staging = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    await writeFile(staging, contents);
    await rename(staging, path);
  } finally {
    await rm(staging, { force: true });
  }
  return true;
}

export async function writeIfMissing(path: string, contents: string): Promise<void> {
  await writeFile(path, contents, { flag: "wx" }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
  });
}

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

/** Points `path` at a directory, replacing an older link. Refuses to replace anything else. */
export async function linkDirectory(target: string, path: string, replaceable = false): Promise<boolean> {
  const info = await lstat(path).catch(() => undefined);
  if (info?.isSymbolicLink()) {
    if (resolve(dirname(path), await readlink(path)) === resolve(target)) return false;
    await rm(path);
  } else if (info !== undefined) {
    if (!replaceable) throw new HarnessError("PROFILE_LINK", `${path} is not a link Paseo Harness made. Move it away and try again.`);
    await rm(path, { recursive: true, force: true });
  }
  await mkdir(dirname(path), { recursive: true });
  // A junction needs no special right on Windows; other systems ignore the type.
  await symlink(target, path, "junction");
  return true;
}

interface Manifest {
  readonly value: Record<string, unknown>;
  readonly bundles: string[];
}

async function readManifest(home: string, scope: string): Promise<Manifest> {
  const value = (await readJson(join(scopeDirectory(home, scope), "package.json"))) ?? { name: `dsh-profile-${dshProfileName(scope)}`, private: true };
  const bundles = (value.dsh as { profile?: { bundles?: unknown } } | undefined)?.profile?.bundles;
  return { value, bundles: Array.isArray(bundles) ? bundles.filter((name): name is string => typeof name === "string") : [] };
}

const withBundles = ({ value }: Manifest, bundles: readonly string[]): Record<string, unknown> => {
  const dsh = (value.dsh as { profile?: object } | undefined) ?? {};
  return { ...value, dsh: { ...dsh, profile: { ...dsh.profile, bundles } } };
};

const isOurs = (name: string) => name === BASE_BUNDLE || name === BUNDLE_NAME;
type Approvals = Record<string, string[]>;
const approvalsOf = (value: Record<string, unknown> | undefined): Approvals =>
  Object.fromEntries(Object.entries(value ?? {}).filter((entry): entry is [string, string[]] => Array.isArray(entry[1]) && entry[1].every((version) => typeof version === "string")));

/** The version approvals of `from` without those in `without`, joined with those of `and`. */
function mergeApprovals(from: Approvals, without: Approvals, and: Approvals): Approvals {
  const result: Approvals = {};
  for (const [key, versions] of Object.entries(from)) {
    const own = versions.filter((version) => !(without[key] ?? []).includes(version));
    if (own.length > 0) result[key] = own;
  }
  for (const [key, versions] of Object.entries(and)) result[key] = [...new Set([...(result[key] ?? []), ...versions])];
  return result;
}

interface Marker {
  globalBundles?: unknown;
  globalApprovals?: unknown;
  globalLinks?: unknown;
}

const texts = (value: unknown): string[] => (Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : []);

/** The packages of a `node_modules` folder that are links to a folder outside the profiles, with their targets. */
async function outsideLinks(home: string, modules: string): Promise<Map<string, string>> {
  const links = new Map<string, string>();
  const tree = await realPath(join(home, "profiles"));
  const visit = async (directory: string, scope: string) => {
    for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
      const path = join(directory, entry.name);
      if (entry.isSymbolicLink()) {
        const target = await realPath(path);
        if (target !== undefined && tree !== undefined && target !== tree && !target.startsWith(tree + sep)) links.set(scope + entry.name, target);
      } else if (scope === "" && entry.isDirectory() && entry.name.startsWith("@")) await visit(path, `${entry.name}/`);
    }
  };
  await visit(modules, "");
  return links;
}

/**
 * Links Global's plugins that live in a folder of the user's into a profile's own packages too: dsh
 * serves its packages to a linked folder only when the profile it runs has the link itself.
 */
async function syncLinks(home: string, id: string, previous: readonly string[]): Promise<string[]> {
  const modules = join(scopeDirectory(home, id), "node_modules");
  const links = await outsideLinks(home, join(scopeDirectory(home, GLOBAL_SCOPE), "node_modules"));
  for (const name of previous) {
    const path = join(modules, ...name.split("/"));
    if (!links.has(name) && (await lstat(path).catch(() => undefined))?.isSymbolicLink()) await rm(path);
  }
  for (const [name, target] of links) await linkDirectory(target, join(modules, ...name.split("/")), true);
  return [...links.keys()];
}

/** The dsh plugins a scope lists itself: without dsh-base, the Bundle, and, in a profile, Global's. */
export async function ownBundles(home: string, scope: string): Promise<string[]> {
  const own = (await readManifest(home, scope)).bundles.filter((name) => !isOurs(name));
  if (scope === GLOBAL_SCOPE) return own;
  const marker = (await readJson(join(scopeDirectory(home, scope), MARKER))) as Marker | undefined;
  const previous = new Set(texts(marker?.globalBundles));
  const global = new Set(await ownBundles(home, GLOBAL_SCOPE));
  return own.filter((name) => !previous.has(name) && !global.has(name));
}

/** Whether a profile has a plugin of its own, also when Global has the same one by now: its package would win over Global's. */
export async function holdsBundle(home: string, id: string, name: string): Promise<boolean> {
  const { dependencies } = (await readManifest(home, id)).value;
  return (dependencies !== null && typeof dependencies === "object" && name in dependencies) || (await ownBundles(home, id)).includes(name);
}

let turn: Promise<unknown> = Promise.resolve();
/** Sessions that open together, and the settings screen, change the profile folders one at a time. */
function inTurn<T>(task: () => Promise<T>): Promise<T> {
  const next = turn.then(task, task);
  turn = next.catch(() => {});
  return next;
}

/**
 * Brings a Harness profile's folder in line with Global: its bundle list, the version approvals of
 * Global's plugins, and the link to Global's packages. The profile's own bundles, patch file, and
 * packages stay. Files are rewritten only when they change, because running agents watch them.
 */
export const syncProfileFolder = (home: string, id: string): Promise<void> => inTurn(() => syncFolder(home, id));

async function syncFolder(home: string, id: string): Promise<void> {
  const directory = scopeDirectory(home, id);
  await mkdir(skillsDirectory(home, id), { recursive: true });
  await linkDirectory(join(scopeDirectory(home, GLOBAL_SCOPE), "node_modules"), join(home, "profiles", "node_modules"));
  await writeIfMissing(join(directory, "pnpm-workspace.yaml"), WORKSPACE_YAML);
  await writeIfMissing(join(directory, "cordis.patch.yml"), "# The settings of this Harness profile's own dsh plugins. Global's settings come after them.\n[]\n");
  await writeIfMissing(join(directory, "cordis.yml"), "[]\n");

  const markerPath = join(directory, MARKER);
  const [manifest, global, own, marker, approvals, globalApprovals] = await Promise.all([
    readManifest(home, id),
    ownBundles(home, GLOBAL_SCOPE),
    ownBundles(home, id),
    readJson(markerPath) as Promise<Marker | undefined>,
    readJson(join(directory, COMPATIBILITY)).then(approvalsOf),
    readJson(join(scopeDirectory(home, GLOBAL_SCOPE), COMPATIBILITY)).then(approvalsOf),
  ]);
  const previous = approvalsOf(marker?.globalApprovals as Record<string, unknown> | undefined);
  // The links and approvals go first: a bundle listed before them would be refused by running agents.
  const globalLinks = await syncLinks(home, id, texts(marker?.globalLinks));
  const merged = mergeApprovals(approvals, previous, globalApprovals);
  if (Object.keys(merged).length > 0 || Object.keys(approvals).length > 0) await writeIfChanged(join(directory, COMPATIBILITY), json(merged));
  await writeIfChanged(join(directory, "package.json"), json(withBundles(manifest, [BASE_BUNDLE, BUNDLE_NAME, ...global, ...own])));
  await writeIfChanged(markerPath, json({ globalBundles: global, globalApprovals, globalLinks }));
}

/** Takes a bundle out of a scope's list without dsh, for one that keeps dsh from starting. */
export async function deselectBundle(home: string, scope: string, name: string): Promise<void> {
  const manifest = await readManifest(home, scope);
  if (isOurs(name) || !manifest.bundles.includes(name)) return;
  await writeIfChanged(join(scopeDirectory(home, scope), "package.json"), json(withBundles(manifest, manifest.bundles.filter((bundle) => bundle !== name))));
}

/**
 * Copies a profile's folder for a new one: its plugins with their settings and approvals, its
 * Skill links, and what its plugins keep there. The two are independent afterwards.
 */
export async function copyProfileFolder(home: string, from: string, to: string): Promise<void> {
  const source = scopeDirectory(home, from);
  const target = scopeDirectory(home, to);
  await cp(source, target, { recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false });
  const manifest = await readManifest(home, to);
  await writeIfChanged(join(target, "package.json"), json({ ...manifest.value, name: `dsh-profile-${dshProfileName(to)}` }));
}

/** Environment values that point into one profile's folder, pointed into another's. */
export const moveEnv = (env: Readonly<Record<string, string>>, from: string, to: string): Record<string, string> =>
  Object.fromEntries(Object.entries(env).map(([name, value]) => [name, value === from || value.startsWith(from + sep) ? to + value.slice(from.length) : value]));

/** Deletes a removed profile's folder. */
export const removeProfileFolder = (home: string, id: string): Promise<void> => rm(scopeDirectory(home, id), { recursive: true, force: true });

/** The IDs with a folder, for finding what a deleted profile left. */
export async function profileFolders(home: string): Promise<string[]> {
  const prefix = `${PROFILE_NAME}-`;
  const entries = await readdir(join(home, "profiles")).catch(() => []);
  return entries.filter((entry) => entry.startsWith(prefix)).map((entry) => entry.slice(prefix.length));
}

export const realPath = (path: string): Promise<string | undefined> => realpath(path).catch(() => undefined);
