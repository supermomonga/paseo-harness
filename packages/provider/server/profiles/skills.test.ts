import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { lstat, mkdir, mkdtemp, readlink, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { skillsDirectory } from "./files.js";
import { sameSource, skillHeader, SkillLibrary, updatable } from "./skills.js";
import { ProfileStore } from "./store.js";

describe("skillHeader", () => {
  const header = (front: string) => skillHeader(`---\n${front}\n---\nText`);
  test("reads plain, quoted, and block descriptions", () => {
    expect(header("name: a\ndescription: Does it: well")).toEqual({ name: "a", description: "Does it: well" });
    expect(header('name: "a"\ndescription: "Says \\"hi\\""')).toEqual({ name: "a", description: 'Says "hi"' });
    expect(header("name: a\ndescription: 'It''s'")).toEqual({ name: "a", description: "It's" });
    expect(header("description: >-\n  One\n  two.\nname: a")).toEqual({ name: "a", description: "One two." });
  });
  test("is absent without front matter or a name", () => {
    expect(skillHeader("# Title")).toBeUndefined();
    expect(skillHeader("---\nname: a")).toBeUndefined();
    expect(header("description: x")).toBeUndefined();
  });
});

test("sameSource knows the short form of a GitHub address", () => {
  expect(sameSource("acme/kit", "https://github.com/Acme/kit.git")).toBe(true);
  expect(sameSource("acme/kit", "git@github.com:acme/kit.git")).toBe(true);
  expect(sameSource("acme/kit", "https://gitlab.com/acme/kit.git")).toBe(false);
});

test("updatable reads the list after the CLI's progress lines", () => {
  expect(updatable('Checking...\n[\n {"name":"a","status":"outdated"},\n {"name":"b","status":"current"}\n]\n')).toEqual(["a"]);
  expect(updatable("No skills found")).toEqual([]);
});

describe("SkillLibrary", () => {
  let root: string;
  let home: string;
  let store: ProfileStore;
  let skills: SkillLibrary;
  const write = async (path: string, name: string) => {
    await mkdir(path, { recursive: true });
    await writeFile(join(path, "SKILL.md"), `---\nname: ${name}\ndescription: About ${name}\n---\n`);
  };
  const used = async () => Object.fromEntries((await skills.list()).map((skill) => [skill.name, skill.used]));
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "ph-skills-"));
    home = join(root, "home");
    store = new ProfileStore(home);
    skills = new SkillLibrary(store, join(root, "user"));
    await write(join(root, "user", ".agents", "skills", "mine"), "mine");
    await write(join(root, "local", "draft"), "draft");
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  test("a Skill the user already had is on everywhere, and off by name where the user says so", async () => {
    const one = await store.create("One", "");
    expect(await used()).toEqual({ mine: ["global", "default", one.id] });
    await skills.use(one.id, "mine", false);
    expect(await used()).toEqual({ mine: ["global", "default"] });
    await skills.use("global", "mine", false);
    await skills.use(one.id, "mine", true);
    expect(await used()).toEqual({ mine: [one.id] });
    expect(skills.remove("mine", () => { throw new Error("no CLI"); })).rejects.toThrow("does not manage");
  });

  test("a linked folder reaches the scopes that have the link, and is never deleted", async () => {
    const one = await store.create("One", "");
    await skills.addLocal(one.id, "draft", join(root, "local", "draft"));
    expect((await used()).draft).toEqual([one.id]);
    expect(await readlink(join(skillsDirectory(home, one.id), "draft"))).toBe(join(root, "local", "draft"));
    await skills.use("global", "draft", true);
    expect((await used()).draft).toEqual(["global", "default", one.id]);
    // Off in one profile against Global: by name, since Global's link reaches it.
    await skills.use("default", "draft", false);
    expect((await used()).draft).toEqual(["global", one.id]);
    await skills.remove("draft", () => { throw new Error("no CLI"); });
    expect((await used()).draft).toBeUndefined();
    expect(await lstat(join(skillsDirectory(home, "global"), "draft")).catch(() => undefined)).toBeUndefined();
    expect((await stat(join(root, "local", "draft", "SKILL.md"))).isFile()).toBe(true);
  });

  test("two Skills of one name, and names that leave the folder, are refused", async () => {
    await write(join(root, "local", "mine"), "mine");
    expect(skills.addLocal("global", "mine", join(root, "local", "mine"))).rejects.toThrow('A Skill named "mine" is already here');
    expect(skills.addLocal("global", "../draft", join(root, "local", "draft"))).rejects.toThrow("cannot name a Skill's folder");
    expect(skills.addLocal("global", "draft", "local/draft")).rejects.toThrow("absolute path");
    expect(skills.addLocal("global", "none", join(root, "local"))).rejects.toThrow("has no SKILL.md");
  });
});
