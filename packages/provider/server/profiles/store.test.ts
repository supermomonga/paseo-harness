import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emptyPrompt, profilesFile, ProfileStore, profileVersion } from "./store.js";

let home: string;
let store: ProfileStore;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "ph-store-"));
  store = new ProfileStore(home);
});
afterEach(() => rm(home, { recursive: true, force: true }));

const names = async () => (await store.read()).profiles.map((profile) => profile.name);

describe("ProfileStore", () => {
  test("starts with `default` only, without writing a file", async () => {
    expect(await names()).toEqual(["default"]);
    expect(await stat(profilesFile(home)).catch(() => undefined)).toBeUndefined();
  });

  test("creates, copies, renames, and deletes profiles", async () => {
    const reviewer = await store.create(" Reviewer ", "Reads code");
    expect(reviewer).toMatchObject({ name: "Reviewer", description: "Reads code", env: {} });
    expect(reviewer.id).toMatch(/^reviewer-[0-9a-f]{4}$/);
    const edited = await store.edit(reviewer.id, { env: { STYLE: "strict" }, prompt: { ...emptyPrompt(), prefix: { mode: "append", text: "Review." } } }, profileVersion(reviewer));
    const copy = await store.create("Copy", "", reviewer.id);
    expect(copy).toMatchObject({ env: { STYLE: "strict" }, prompt: edited.prompt, description: "" });
    expect(await store.edit(copy.id, { name: "Second" }, profileVersion(copy))).toMatchObject({ id: copy.id, name: "Second" });
    await store.remove(reviewer.id);
    expect(await names()).toEqual(["default", "Second"]);
    expect((await store.read()).removed).toEqual({ [reviewer.id]: "Reviewer" });
  });

  test("refuses what would break `default`, a name twice, and a write from an old screen", async () => {
    const [base] = (await store.read()).profiles;
    const one = await store.create("One", "");
    expect(store.create("one", "")).rejects.toThrow("Another profile has this name.");
    expect(store.edit("default", { name: "Main" }, profileVersion(base!))).rejects.toThrow("keeps its name");
    expect(store.remove("default")).rejects.toThrow("cannot be deleted");
    await store.edit(one.id, { description: "Changed" }, profileVersion(one));
    expect(store.edit(one.id, { description: "Older" }, profileVersion(one))).rejects.toThrow("changed after the screen loaded it");
    expect(store.edit(one.id, { env: { DSH_HOME: "/x" } }, profileVersion((await store.read()).profiles[1]!))).rejects.toThrow("Harness Home");
    expect(store.edit(one.id, { prompt: { ...emptyPrompt(), suffix: { mode: "replace", text: "{{nope}}" } } }, profileVersion((await store.read()).profiles[1]!))).rejects.toThrow("Persona suffix");
    expect((await store.read()).profiles[1]).toMatchObject({ description: "Changed", env: {}, prompt: emptyPrompt() });
  });

  test("a project's profile returns to `default` with the profile", async () => {
    const one = await store.create("One", "");
    await store.setProject("a", one.id);
    await store.setProject("b", one.id);
    await store.setProject("b", null);
    expect(store.setProject("c", "gone-0000")).rejects.toThrow("no longer exists");
    expect((await store.read()).projects).toEqual({ a: one.id });
    await store.remove(one.id);
    expect((await store.read()).projects).toEqual({});
  });

  test("changes made at once take turns, and only the user's account reads the file", async () => {
    const seen: number[] = [];
    store.subscribe((state) => seen.push(state.profiles.length));
    await Promise.all(["A", "B", "C", "D"].map((name) => store.create(name, "")));
    expect(await names()).toEqual(["default", "A", "B", "C", "D"]);
    expect(seen).toEqual([2, 3, 4, 5]);
    if (process.platform !== "win32") expect((await stat(profilesFile(home))).mode & 0o777).toBe(0o600);
  });

  test("reads only what it understands from the file, and never replaces an unreadable one", async () => {
    await writeFile(
      profilesFile(home),
      JSON.stringify({
        profiles: [{ id: "../x", name: "Outside" }, { id: "one", name: "One", env: { OK: "1", DSH_HOME: "/x", N: 2 }, skills: { a: false, b: "no" }, prompt: { prefix: { mode: "other", text: 3 } } }, { id: "one", name: "Twice" }],
        projects: { a: "one", b: "gone" },
      }),
    );
    const state = await store.read();
    expect(state.profiles.map(({ id }) => id)).toEqual(["default", "one"]);
    expect(state.profiles[1]).toEqual({ id: "one", name: "One", description: "", prompt: emptyPrompt(), skills: { a: false }, env: { OK: "1" } });
    expect(state.projects).toEqual({ a: "one" });
    await writeFile(profilesFile(home), "{ broken");
    expect(store.create("Two", "")).rejects.toThrow("is not valid JSON");
    expect(await readFile(profilesFile(home), "utf8")).toBe("{ broken");
  });
});
