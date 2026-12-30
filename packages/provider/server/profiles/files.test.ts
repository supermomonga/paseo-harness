import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { lstat, mkdir, mkdtemp, readFile, readlink, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { copyProfileFolder, deselectBundle, holdsBundle, linkDirectory, moveEnv, ownBundles, profileFolders, readJson, removeProfileFolder, scopeDirectory, syncProfileFolder } from "./files.js";

const BASE = "@deepseek-ai/dsh-base";
const BUNDLE = "@supermomonga/paseo-harness-bundle";

let root: string;
let home: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "ph-files-"));
  home = join(root, "home");
  await setManifest("global", [BASE, BUNDLE, "shared"]);
});
afterEach(() => rm(root, { recursive: true, force: true }));

const write = async (path: string, text: string) => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
};
const setManifest = (scope: string, bundles: string[], dependencies?: Record<string, string>) =>
  write(join(scopeDirectory(home, scope), "package.json"), JSON.stringify({ name: "p", private: true, ...(dependencies ? { dependencies } : {}), dsh: { profile: { bundles } } }));
const bundles = async (scope: string) => ((await readJson(join(scopeDirectory(home, scope), "package.json")))!.dsh as { profile: { bundles: string[] } }).profile.bundles;

describe("syncProfileFolder", () => {
  test("lists Global's plugins before the profile's own, and follows Global", async () => {
    await syncProfileFolder(home, "one");
    expect(await bundles("one")).toEqual([BASE, BUNDLE, "shared"]);
    await setManifest("one", [BASE, BUNDLE, "shared", "own"], { own: "1.0.0" });
    await setManifest("global", [BASE, BUNDLE, "later"]);
    await syncProfileFolder(home, "one");
    expect(await bundles("one")).toEqual([BASE, BUNDLE, "later", "own"]);
    expect(await ownBundles(home, "one")).toEqual(["own"]);
    expect(await readlink(join(home, "profiles", "node_modules"))).toBe(join(scopeDirectory(home, "global"), "node_modules"));
  });

  test("leaves files alone that would not change, because running agents watch them", async () => {
    await syncProfileFolder(home, "one");
    const files = ["package.json", "cordis.patch.yml", "cordis.yml", ".paseo-harness.json"].map((name) => join(scopeDirectory(home, "one"), name));
    const times = async () => Promise.all(files.map(async (file) => (await stat(file, { bigint: true })).mtimeNs));
    const before = await times();
    await Promise.all([syncProfileFolder(home, "one"), syncProfileFolder(home, "one")]);
    expect(await times()).toEqual(before);
  });

  test("gives a profile Global's version approvals, and takes them back, but keeps its own", async () => {
    const approvals = (scope: string) => join(scopeDirectory(home, scope), "compatibility.json");
    await write(approvals("global"), JSON.stringify({ "shared@1.0.0": ["0.4.0"] }));
    await write(approvals("one"), JSON.stringify({ "own@1.0.0": ["0.4.0"] }));
    await syncProfileFolder(home, "one");
    expect(await readJson(approvals("one"))).toEqual({ "own@1.0.0": ["0.4.0"], "shared@1.0.0": ["0.4.0"] });
    await write(approvals("global"), "{}");
    await syncProfileFolder(home, "one");
    expect(await readJson(approvals("one"))).toEqual({ "own@1.0.0": ["0.4.0"] });
  });

  test("links Global's plugins from a folder of the user's into the profile's packages", async () => {
    const plugin = join(root, "plugin");
    await mkdir(plugin);
    const modules = join(scopeDirectory(home, "global"), "node_modules");
    await mkdir(join(modules, "@acme"), { recursive: true });
    await symlink(plugin, join(modules, "@acme", "linked"));
    await syncProfileFolder(home, "one");
    const link = join(scopeDirectory(home, "one"), "node_modules", "@acme", "linked");
    expect(await readlink(link)).toBe(plugin);
    await rm(join(modules, "@acme", "linked"));
    await syncProfileFolder(home, "one");
    expect(await lstat(link).catch(() => undefined)).toBeUndefined();
    expect((await stat(plugin)).isDirectory()).toBe(true);
  });
});

describe("a plugin in a profile and in Global", () => {
  test("holdsBundle still finds the profile's own package after Global got the plugin", async () => {
    await syncProfileFolder(home, "one");
    await setManifest("one", [BASE, BUNDLE, "shared", "both"], { both: "1.0.0" });
    await setManifest("global", [BASE, BUNDLE, "shared", "both"]);
    await syncProfileFolder(home, "one");
    expect(await ownBundles(home, "one")).toEqual([]);
    expect(await holdsBundle(home, "one", "both")).toBe(true);
    expect(await holdsBundle(home, "one", "shared")).toBe(false);
  });

  test("a plugin that ships with dsh is held by the list alone", async () => {
    await syncProfileFolder(home, "one");
    await setManifest("one", [BASE, BUNDLE, "shared", "shipped"]);
    expect(await holdsBundle(home, "one", "shipped")).toBe(true);
  });

  test("deselectBundle takes a plugin out of the list, but never dsh-base or the Bundle", async () => {
    await syncProfileFolder(home, "one");
    for (const name of [BASE, BUNDLE, "shared", "unknown"]) await deselectBundle(home, "one", name);
    expect(await bundles("one")).toEqual([BASE, BUNDLE]);
  });
});

describe("profile folders", () => {
  test("a copy is independent, and only deleting it removes its folder", async () => {
    await syncProfileFolder(home, "one");
    await write(join(scopeDirectory(home, "one"), "data", "notes.txt"), "kept");
    const skill = join(root, "skill");
    await mkdir(skill);
    await linkDirectory(skill, join(scopeDirectory(home, "one"), "skills", "a"));
    await copyProfileFolder(home, "one", "two");
    expect((await readJson(join(scopeDirectory(home, "two"), "package.json")))!.name).toBe("dsh-profile-paseo-harness-two");
    expect(await readlink(join(scopeDirectory(home, "two"), "skills", "a"))).toBe(skill);
    expect((await profileFolders(home)).sort()).toEqual(["one", "two"]);
    await removeProfileFolder(home, "two");
    expect(await profileFolders(home)).toEqual(["one"]);
    expect((await stat(skill)).isDirectory()).toBe(true);
    expect(await readFile(join(scopeDirectory(home, "one"), "data", "notes.txt"), "utf8")).toBe("kept");
  });

  test("moveEnv points values into the copy, and no others", () => {
    expect(moveEnv({ A: "/p/one", B: join("/p/one", "x"), C: "/p/one-more", D: "text" }, "/p/one", "/p/two")).toEqual({ A: "/p/two", B: join("/p/two", "x"), C: "/p/one-more", D: "text" });
  });

  test("linkDirectory does not replace a folder it did not make", async () => {
    const own = join(root, "own");
    await write(join(own, "file"), "x");
    expect(linkDirectory(root, own)).rejects.toThrow("is not a link Paseo Harness made");
    expect(await readFile(join(own, "file"), "utf8")).toBe("x");
  });
});
