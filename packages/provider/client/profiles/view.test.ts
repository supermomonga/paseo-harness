import { describe, expect, test } from "bun:test";
import type { Candidates, ProfileList, SkillState } from "../../shared/profiles";
import { addInput, answered, envFromRows, profileChoicePatch, profileControl, promptSummary, searchSkills, skillHint, sourceText, withoutUpdates } from "./view";

const list: ProfileList = {
  profiles: [
    { id: "default", name: "default", description: "" },
    { id: "reviewer-b10a", name: "Reviewer", description: "Reads code" },
  ],
  projects: { storefront: "reviewer-b10a", old: "gone-0000" },
};
const COMMIT = "811e97c35211f1fb1e360588c7380316aa0a6d94";

describe("profileControl", () => {
  const control = (context: "agent" | "draft" | "new-workspace", profile?: string, projectId: string | null = null) =>
    profileControl(list, { context, options: profile === undefined ? {} : { harness_profile: profile } }, projectId);

  test("an agent shows the profile it was created with, and cannot change it", () => {
    expect(control("agent", "reviewer-b10a")).toMatchObject({ value: "reviewer-b10a", disabled: true });
    // A profile that is gone, or an agent from before Harness profiles.
    expect(control("agent", "gone-0000")).toMatchObject({ value: "default", disabled: true });
    expect(control("agent")).toMatchObject({ value: "default", disabled: true });
  });

  test("the New workspace screen names the project's profile until one is chosen", () => {
    expect(control("new-workspace", undefined, "storefront").value).toBe("reviewer-b10a");
    expect(control("new-workspace", undefined, "docs").value).toBe("default");
    expect(control("new-workspace", undefined, "old").value).toBe("default");
    expect(control("new-workspace", undefined, null).value).toBe("default");
    expect(control("new-workspace", "default", "storefront")).toMatchObject({ value: "default", disabled: false });
  });

  test("a draft offers the project's default without naming it", () => {
    expect(control("draft")).toMatchObject({ value: "", disabled: false });
    expect(control("draft").options.map(({ label }) => label)).toEqual(["Project default", "default", "Reviewer"]);
    expect(control("draft", "reviewer-b10a").value).toBe("reviewer-b10a");
    expect(control("draft", "gone-0000").value).toBe("");
    expect(profileChoicePatch("")).toEqual({ harness_profile: null });
    expect(profileChoicePatch("default")).toEqual({ harness_profile: "default" });
  });
});

test("promptSummary says how a profile's prompt relates to Global's", () => {
  const inherit = { mode: "inherit", text: "" } as const;
  expect(promptSummary({ prefix: inherit, suffix: { mode: "append", text: " " } })).toBe("as in Global");
  expect(promptSummary({ prefix: { mode: "append", text: "x" }, suffix: inherit })).toBe("prefix adds to Global · suffix as in Global");
  expect(promptSummary({ prefix: { mode: "replace", text: "x" }, suffix: { mode: "replace", text: "" } })).toBe("own prefix · no suffix");
});

test("envFromRows drops empty rows and names each row's problem", () => {
  expect(envFromRows([{ name: " A ", value: "1" }, { name: "", value: "" }])).toEqual({ env: { A: "1" }, problems: [undefined, undefined], valid: true });
  const { problems, valid } = envFromRows([{ name: "A", value: "1" }, { name: "A", value: "2" }, { name: "", value: "3" }]);
  expect(valid).toBe(false);
  expect(problems).toEqual([undefined, "This variable is here twice.", expect.stringContaining("Use letters")]);
});

describe("adding", () => {
  const repository: Candidates = {
    source: "repo",
    plugins: [{ name: "one", description: "", spec: `git+https://x/r.git#${COMMIT}`, path: "" }, { name: "two", description: "", spec: `git+https://x/r.git#${COMMIT}&path:/two`, path: "two" }],
    skills: [{ name: "notes", description: "", source: "https://x/r.git", path: "skills/notes", local: false }],
  };

  test("a repository's chosen plugins and Skills are added by name", () => {
    expect(addInput("global", repository, new Set(["plugin:two", "skill:notes"]))).toEqual({
      kind: "add",
      scope: "global",
      plugins: [{ name: "two", spec: repository.plugins[1]!.spec }],
      skills: [{ name: "notes", source: "https://x/r.git", local: false }],
    });
  });

  test("a package is added without a choice, and without a name dsh does not know yet", () => {
    const candidates: Candidates = { source: "pkg@1", plugins: [{ name: "pkg@1", description: "", spec: "pkg@1", path: "" }], skills: [] };
    expect(addInput("default", candidates, new Set()).plugins).toEqual([{ spec: "pkg@1" }]);
  });

  test("each answer joins the ones given before", () => {
    const input = addInput("global", repository, new Set(["plugin:one"]));
    const versions = [{ plugin: "one@1.0.0", runtime: "0.4.0", requirements: {} }];
    const built = answered(input, { kind: "builds", plugin: "one", packages: ["a", "b"] });
    const all = answered(answered(answered(built, { kind: "builds", plugin: "one", packages: ["b", "c"] }), { kind: "versions", plugin: "one", versions }), { kind: "move", plugin: "one", profiles: ["Reviewer"] });
    expect(all).toEqual({ ...input, approvedBuilds: ["a", "b", "c"], approvedVersions: [{ plugin: "one@1.0.0", runtime: "0.4.0" }], move: true });
  });
});

test("withoutUpdates keeps the updates not made yet", () => {
  const updates = { plugins: [{ name: "one", installed: "1.0.0", version: "1.1.0" }, { name: "two", installed: "1.0.0", version: "2.0.0" }], skills: ["notes"], problems: [] };
  expect(withoutUpdates(updates, { kind: "update-plugin", scope: "global", name: "one", version: "1.1.0" }).plugins.map(({ name }) => name)).toEqual(["two"]);
  expect(withoutUpdates(updates, { kind: "update-skills", names: ["notes"] }).skills).toEqual([]);
});

test("sourceText shortens a pinned commit and leaves other addresses", () => {
  expect(sourceText(`git+https://github.com/acme/kit.git#${COMMIT}&path:/packages/quote`)).toBe("https://github.com/acme/kit at 811e97c, in packages/quote");
  expect(sourceText(`git+https://github.com/acme/kit.git#${COMMIT}`)).toBe("https://github.com/acme/kit at 811e97c");
  expect(sourceText("file:/srv/tool.tgz")).toBe("file:/srv/tool.tgz");
  expect(sourceText("^1.0.0")).toBe("^1.0.0");
});

test("Skills are found by every word, and say where they are from", () => {
  const skill: SkillState = { name: "release-notes", description: "Writes notes", origin: "store", source: "acme/kit", used: ["global"] };
  const other: SkillState = { name: "review", description: "", origin: "user", source: "/home/a/.agents/skills/review", used: [] };
  expect(searchSkills([skill, other], " NOTES writes ")).toEqual([skill]);
  expect(searchSkills([skill, other], "")).toEqual([skill, other]);
  expect(skillHint(skill, "global")).toBe("Writes notes\nInstalled from acme/kit.");
  expect(skillHint(skill, "default")).toBe("Writes notes\nInstalled from acme/kit. On in Global.");
  expect(skillHint(other, "default")).toBe("In /home/a/.agents/skills/review.");
});
