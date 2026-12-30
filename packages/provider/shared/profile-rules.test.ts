import { describe, expect, test } from "bun:test";
import { composePrompt, envProblem, isHarness, isProfileId, looksSecret, newProfileId, profileNameProblem, skillUsed } from "./profile-rules.js";

describe("Harness profile names and IDs", () => {
  test("an ID that could leave the profiles folder, or means Global, is refused", () => {
    expect(["default", "reviewer-b10a", "a"].map(isProfileId)).toEqual([true, true, true]);
    expect(["", "..", "a/b", "a\\b", "-a", "A", "global", "a".repeat(49), 3, undefined].filter(isProfileId)).toEqual([]);
  });

  test("a name must be visible, short, and unlike the others", () => {
    expect(profileNameProblem(" Reviewer ", ["default"])).toBeUndefined();
    expect(profileNameProblem("レビュー担当", ["default"])).toBeUndefined();
    expect(profileNameProblem("  ", [])).toBe("Enter a name.");
    expect(profileNameProblem("a".repeat(41), [])).toBe("Use at most 40 characters.");
    expect(profileNameProblem("a\u200Bb", [])).toBe("Use visible characters only.");
    expect(profileNameProblem("GLOBAL", [])).toBe('"Global" is the name of the settings every profile shares.');
    expect(profileNameProblem("reviewer", ["default", "Reviewer "])).toBe("Another profile has this name.");
  });

  test("a new ID is a valid folder name for any name, and is not taken", () => {
    expect(newProfileId("Code Review!", "b10a", new Set())).toBe("code-review-b10a");
    expect(newProfileId("Éditeur", "b10a", new Set())).toBe("editeur-b10a");
    expect(newProfileId("レビュー担当", "b10a", new Set())).toBe("profile-b10a");
    expect(newProfileId("Tools", "b10a", new Set(["tools-b10a", "tools-b10a-2"]))).toBe("tools-b10a-3");
    expect(isProfileId(newProfileId("x".repeat(40), "b10a", new Set()))).toBe(true);
  });
});

describe("composePrompt", () => {
  const compose = (mode: "inherit" | "append" | "replace", text: string, global = "Global text.\n") => composePrompt(global, { mode, text });
  test("keeps, extends, or replaces Global's text", () => {
    expect(compose("inherit", "kept for later")).toBe("Global text.\n");
    expect(compose("append", "More.")).toBe("Global text.\n\nMore.");
    expect(compose("append", "  ")).toBe("Global text.\n");
    expect(compose("append", "More.", "")).toBe("More.");
    expect(compose("replace", "Own.")).toBe("Own.");
    expect(compose("replace", "")).toBe("");
  });
});

describe("environment variables", () => {
  test("Paseo's own and dsh's home cannot be set, in any case", () => {
    expect(envProblem("REVIEW_STYLE", "strict")).toBeUndefined();
    expect(envProblem("dsh_home", "/x")).toContain("Harness Home");
    expect(envProblem("Paseo_harness_dsh", "/x")).toContain("PASEO_");
    for (const name of ["", "1A", "A-B", "A B", "A="]) expect(envProblem(name, "x")).toContain("Use letters");
    expect(envProblem("A", "a\nb")).toBe("Use a single line.");
    expect(envProblem("A", "a".repeat(4097))).toBe("Use at most 4,096 characters.");
  });

  test("names that suggest a secret are noticed", () => {
    expect(["OPENAI_API_KEY", "github_token", "DB_PASSWORD", "APIKEY", "KEY"].filter(looksSecret)).toEqual(["OPENAI_API_KEY", "github_token", "DB_PASSWORD", "APIKEY", "KEY"]);
    expect(["KEYBOARD", "MONKEY", "TOKENIZER", "REVIEW_STYLE"].filter(looksSecret)).toEqual([]);
  });
});

test("a Skill follows the profile's choice, then Global's, and is on without either", () => {
  expect(skillUsed("a", {}, {})).toBe(true);
  expect(skillUsed("a", {}, { a: false })).toBe(false);
  expect(skillUsed("a", { a: true }, { a: false })).toBe(true);
  expect(skillUsed("a", { a: false }, {})).toBe(false);
});

test("only this plugin's agents are its own, with a model or without", () => {
  expect(["paseo-harness", "paseo-harness/deepseek-official/deepseek-flash", "paseo-harness-2", "claude", undefined].map(isHarness)).toEqual([true, true, false, false, false]);
});
