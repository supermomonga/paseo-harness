import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { catalogRevision } from "./catalog-revision.js";

describe("the catalog revision", () => {
  let home: string | undefined;
  afterEach(async () => {
    if (home) await rm(home, { recursive: true, force: true });
  });

  test("follows Command Code's plan and its models, not when they were read", async () => {
    home = await mkdtemp(join(tmpdir(), "ph-revision-"));
    const cache = join(home, "cache", "paseo-harness");
    await mkdir(cache, { recursive: true });
    const write = (plan: string | null, observedAt: number, fetchedAt: number, ids: string[]) =>
      Promise.all([
        writeFile(join(cache, "commandcode-plan.json"), JSON.stringify({ key: "k", planId: plan, observedAt })),
        writeFile(join(cache, "commandcode-catalog.json"), JSON.stringify({ format: 2, fetchedAt, refreshAfterSeconds: 900, models: ids.map((id) => ({ id, name: id, hidden: false, zdr: true, minimumPlan: "individual-go", category: "opensource" })) })),
      ]);
    const none = await catalogRevision(home, "1");
    await write("individual-goat", 1, 1, ["a"]);
    const first = await catalogRevision(home, "1");
    expect(first).not.toBe(none);
    await write("individual-goat", 2, 2, ["a"]);
    expect(await catalogRevision(home, "1")).toBe(first);
    await write("individual-pro", 3, 3, ["a"]);
    const upgraded = await catalogRevision(home, "1");
    expect(upgraded).not.toBe(first);
    await write("individual-pro", 4, 4, ["a", "b"]);
    expect(await catalogRevision(home, "1")).not.toBe(upgraded);
  });

  test("follows Sakura AI Engine's key and available models, not when they were read", async () => {
    home = await mkdtemp(join(tmpdir(), "ph-revision-"));
    const cache = join(home, "cache", "paseo-harness");
    await mkdir(cache, { recursive: true });
    const write = (key: string, fetchedAt: number, ids: string[]) =>
      writeFile(join(cache, "sakura-ai-engine-catalog.json"), JSON.stringify({ format: 1, key, fetchedAt, ids }));
    const none = await catalogRevision(home, "1");
    await write("k1", 1, ["a"]);
    const first = await catalogRevision(home, "1");
    expect(first).not.toBe(none);
    await write("k1", 2, ["a"]);
    expect(await catalogRevision(home, "1")).toBe(first);
    await write("k1", 3, ["a", "b"]);
    const more = await catalogRevision(home, "1");
    expect(more).not.toBe(first);
    await write("k2", 4, ["a", "b"]);
    expect(await catalogRevision(home, "1")).not.toBe(more);
  });
});
