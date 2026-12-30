import { describe, expect, test } from "bun:test";
import type { PaseoApi } from "../paseo-api.js";
import { agentsUsing, projectProfile } from "./handlers.js";
import { defaultProfile } from "./store.js";

test("projectProfile falls back to `default` for a project without a profile, or with one that is gone", () => {
  const state = { profiles: [defaultProfile(), { ...defaultProfile(), id: "one", name: "One" }], projects: { a: "one", b: "gone" } };
  expect(["a", "b", "c", null, undefined].map((project) => projectProfile(state, project))).toEqual(["one", "default", "default", "default", "default"]);
});

describe("agentsUsing", () => {
  const agent = (provider: string, profile?: string) => ({ agent: { provider, ...(profile ? { options: { harness_profile: profile } } : {}) } });
  const pages = [
    { entries: [agent("paseo-harness", "one"), agent("paseo-harness"), agent("claude", "one")], pageInfo: { hasMore: true, nextCursor: "2" } },
    { entries: [agent("paseo-harness", "one"), agent("paseo-harness", "default")], pageInfo: { hasMore: false } },
  ];
  const api = { agents: { list: async ({ page }: { page: { cursor?: string } }) => pages[page.cursor === "2" ? 1 : 0] } } as unknown as PaseoApi;
  test("counts this plugin's agents over every page; one that names no profile runs `default`", async () => {
    expect(await agentsUsing(api, "one")).toBe(2);
    expect(await agentsUsing(api, "default")).toBe(2);
    expect(await agentsUsing(api, "two")).toBe(0);
  });
});
