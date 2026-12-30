import { describe, expect, test } from "bun:test";
import { excludedSkills, layerRows, layerText, needsLayer, type LayerRows } from "./overlay.js";
import { defaultProfile, type ProfileDefinition } from "./store.js";

const profile = (changes: Partial<ProfileDefinition> = {}): ProfileDefinition => ({ ...defaultProfile(), ...changes });
const state = { globalSkills: {} };
const global: LayerRows = {
  "system-prompt": { personaPrefix: "Global prefix.", personaSuffix: "", identity: true },
  "skill-filesystem": { customSkillDirs: ["/shared"] },
  "tool-skill": { excludedSkills: ["old"] },
};

describe("a profile's layer over Global", () => {
  test("is not needed while the profile changes nothing", () => {
    expect(needsLayer({ profile: profile(), state })).toBe(false);
    // Text that is kept for later, or empty, changes nothing either.
    expect(needsLayer({ profile: profile({ prompt: { prefix: { mode: "inherit", text: "x" }, suffix: { mode: "append", text: " " } } }), state })).toBe(false);
    expect(layerRows({ profile: profile(), state }, global)).toEqual([]);
  });

  test("changes only its own fields, and repeats the rest of Global's configuration", () => {
    const rows = layerRows(
      {
        profile: profile({ prompt: { prefix: { mode: "append", text: "Review." }, suffix: { mode: "replace", text: "Own suffix." } }, skills: { a: false } }),
        state: { globalSkills: { b: false } },
        skillsFolder: "/profile/skills",
      },
      global,
    );
    expect(rows).toEqual([
      { id: "system-prompt", config: { personaPrefix: "Global prefix.\n\nReview.", personaSuffix: "Own suffix.", identity: true } },
      { id: "skill-filesystem", config: { customSkillDirs: ["/shared", "/profile/skills"] } },
      { id: "tool-skill", config: { excludedSkills: ["old", "a", "b"] } },
    ]);
  });

  test("a profile can use a Skill that Global leaves out", () => {
    expect(excludedSkills({ skills: { b: true } }, { globalSkills: { a: false, b: false } })).toEqual(["a"]);
  });

  test("is written as YAML that any text survives", () => {
    const text = layerText([{ id: "system-prompt", config: { personaPrefix: "a: b\n# not a comment" } }]);
    expect(Bun.YAML.parse(text)).toEqual([{ id: "system-prompt", config: { personaPrefix: "a: b\n# not a comment" } }]);
  });
});
