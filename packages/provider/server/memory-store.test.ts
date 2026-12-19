import { afterEach, describe, expect, test } from "bun:test";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { mkdtemp, readFile, rm, stat, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MEMORY_INDEX_MAX_BYTES,
  memoryNameProblem,
  normalizeMemoryTopicFields,
  parseMemoryMarkdown,
  renderMemoryMarkdown,
  renderMemoryIndex,
  truncateMemoryIndex,
  utf8ByteLength,
} from "../shared/memory-rules.js";
import {
  MemoryStoreError,
  applyExtractionChanges,
  canonicalMemoryRoot,
  deleteMemoryTopic,
  listMemoryTopics,
  memoryProjectForKey,
  projectKeyForRoot,
  readMemoryIndexSnapshot,
  readMemoryProjectState,
  readMemorySettings,
  readMemoryTopic,
  recordMemoryExtractionOutcome,
  resolveMemoryProject,
  saveMemoryTopic,
  snapshotMemory,
  writeMemorySettings,
} from "./memory-store.js";
import { MemoryProjectDirectory, registerMemoryUi } from "./memory.js";

const cleanups: string[] = [];
afterEach(async () => {
  for (const path of cleanups.splice(0)) await rm(path, { recursive: true, force: true });
});

async function tempDirectory(prefix: string): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), prefix));
  cleanups.push(path);
  return path;
}

async function workspaceWithGit(): Promise<{ home: string; cwd: string }> {
  const root = await tempDirectory("ph-memory-");
  const home = join(root, "home");
  const cwd = join(root, "repo");
  await mkdir(join(cwd, ".git"), { recursive: true });
  return { home, cwd };
}

const sample = {
  name: "feedback-testing",
  title: "Use a real database in tests",
  description: "Integration tests must hit a real database",
  type: "feedback" as const,
  body: "Use the real database in integration tests.\n\n**Why:** mocked tests missed a migration failure.\n**How to apply:** when adding database tests.",
};

describe("memory rules", () => {
  test("validates names, fields, and secrets", () => {
    expect(memoryNameProblem("feedback-testing")).toBeUndefined();
    expect(memoryNameProblem("Feedback")).toContain("lowercase");
    expect(memoryNameProblem("../memory")).toContain("lowercase");
    expect(memoryNameProblem("memory")).toContain("reserved");
    expect(memoryNameProblem("con")).toContain("reserved");
    expect(() => normalizeMemoryTopicFields({ ...sample, description: "two\nlines" })).toThrow(/single line/u);
    expect(() => normalizeMemoryTopicFields({ ...sample, type: "other" as never })).toThrow(/type must be/u);
    expect(() => normalizeMemoryTopicFields({ ...sample, body: "API key: sk-proj-abcdefghijklmnopqrstuvwx" })).toThrow(
      /Refusing to save/u,
    );
    expect(() => normalizeMemoryTopicFields({ ...sample, body: "-----BEGIN OPENSSH PRIVATE KEY-----" })).toThrow(
      /Refusing to save/u,
    );
    expect(normalizeMemoryTopicFields({ ...sample, body: sample.body.replace(/\n/gu, "\r\n") }).body).toBe(sample.body);
  });

  test("round-trips frontmatter and preserves unknown fields", () => {
    const markdown = renderMemoryMarkdown(
      { ...sample, modified: "2026-12-17T00:00:00.000Z" },
      { unknownTop: ['owner: "maintainer"'], unknownMeta: ["  source: import"] },
    );
    const parsed = parseMemoryMarkdown(markdown);
    expect(parsed.hasFrontmatter).toBe(true);
    expect(parsed.name).toBe(sample.name);
    expect(parsed.title).toBe(sample.title);
    expect(parsed.description).toBe(sample.description);
    expect(parsed.type).toBe("feedback");
    expect(parsed.modified).toBe("2026-12-17T00:00:00.000Z");
    expect(parsed.body).toBe(sample.body);
    expect(parsed.unknownTop).toEqual(['owner: "maintainer"']);
    expect(parsed.unknownMeta).toEqual(["  source: import"]);
    const rerendered = renderMemoryMarkdown(
      { ...sample, modified: "2026-12-17T00:00:00.000Z" },
      { unknownTop: parsed.unknownTop, unknownMeta: parsed.unknownMeta },
    );
    expect(rerendered).toBe(markdown);
  });

  test("generates and truncates the index by line and byte limits", () => {
    const topics = [
      { name: "b", title: "B [title]", description: "second", modified: "2026-12-16T00:00:00.000Z" },
      { name: "a", description: "first", modified: "2026-12-17T00:00:00.000Z" },
    ];
    const index = renderMemoryIndex(topics);
    expect(index).toBe("- [a](a.md) — first\n- [B (title)](b.md) — second");
    const many = Array.from({ length: 205 }, (_, number) => `- line ${number}`).join("\n");
    const truncated = truncateMemoryIndex(many);
    expect(truncated.truncated).toBe(true);
    expect(truncated.lines).toBe(200);
    expect(truncated.text).toContain("WARNING");
    const wide = `- ${"あ".repeat(10_000)}`;
    const byteTruncated = truncateMemoryIndex(wide);
    expect(byteTruncated.truncated).toBe(true);
    expect(utf8ByteLength(byteTruncated.text.split("\n\n>")[0] ?? "")).toBeLessThanOrEqual(MEMORY_INDEX_MAX_BYTES);
    expect(utf8ByteLength("あ")).toBe(3);
  });
});

describe("memory store", () => {
  test("resolves canonical git roots and shared worktree keys", async () => {
    const root = await tempDirectory("ph-worktree-");
    const main = join(root, "main");
    await mkdir(join(main, ".git", "worktrees", "wt"), { recursive: true });
    const worktree = join(root, "wt");
    await mkdir(worktree, { recursive: true });
    await writeFile(join(worktree, ".git"), `gitdir: ${join(main, ".git", "worktrees", "wt")}\n`);
    await writeFile(join(main, ".git", "worktrees", "wt", "commondir"), "../..\n");
    expect(await canonicalMemoryRoot(worktree)).toBe(await canonicalMemoryRoot(main));
    const plain = join(root, "plain");
    await mkdir(plain, { recursive: true });
    expect(await canonicalMemoryRoot(plain)).toBe(plain);
    const longA = projectKeyForRoot(`/${"a".repeat(100)}/one`);
    const longB = projectKeyForRoot(`/${"a".repeat(100)}/two`);
    expect(longA).not.toBe(longB);
    expect(longA).toMatch(/^--[A-Za-z0-9_-]{1,80}-[0-9a-f]{10}--$/u);
    expect(() => memoryProjectForKey(root, "../../escape", root)).toThrow(/Invalid memory project key/u);
  });

  test("reads, writes, and versions global settings", async () => {
    const home = await tempDirectory("ph-settings-");
    const initial = await readMemorySettings(home);
    expect(initial.values).toEqual({ autoMemoryEnabled: true, autoExtractEnabled: true });
    expect(initial.revision).toBe("missing");
    const saved = await writeMemorySettings(home, { autoExtractEnabled: false }, initial.revision);
    expect(saved.values).toEqual({ autoMemoryEnabled: true, autoExtractEnabled: false });
    expect((await readMemorySettings(home)).values).toEqual(saved.values);
    await expect(writeMemorySettings(home, { autoMemoryEnabled: false }, initial.revision)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    await writeFile(join(home, "memory", "settings.json"), "{not json");
    const corrupt = await readMemorySettings(home);
    expect(corrupt.values).toEqual({ autoMemoryEnabled: true, autoExtractEnabled: true });
    expect(corrupt.warning).toContain("not valid JSON");
  });

  test("creates, updates, preserves unknown frontmatter, and deletes topics with a generated index", async () => {
    const { home, cwd } = await workspaceWithGit();
    const project = await resolveMemoryProject(home, cwd);
    const saved = await saveMemoryTopic(project, { ...sample, expectedVersion: null });
    expect(saved.saved).toEqual(["feedback-testing"]);
    const topicFile = join(project.projectDir, "feedback-testing.md");
    const raw = await readFile(topicFile, "utf8");
    expect(raw).toContain('name: "feedback-testing"');
    expect(raw).toContain('type: "feedback"');
    expect(raw).toContain("modified:");
    expect(await readFile(project.indexFile, "utf8")).toBe(
      "- [Use a real database in tests](feedback-testing.md) — Integration tests must hit a real database",
    );
    const topic = await readMemoryTopic(project, "feedback-testing");
    expect(topic.body).toBe(sample.body);
    await expect(saveMemoryTopic(project, { ...sample, expectedVersion: null })).rejects.toMatchObject({ code: "EXISTS" });
    await expect(
      saveMemoryTopic(project, { ...sample, description: "changed", expectedVersion: "wrong" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });

    // Unknown frontmatter keys survive an update made through the store.
    await writeFile(
      topicFile,
      renderMemoryMarkdown(
        { ...sample, modified: "2026-12-17T00:00:00.000Z" },
        { unknownTop: ['owner: "maintainer"'], unknownMeta: ["  source: imported"] },
      ),
    );
    const withUnknown = await readMemoryTopic(project, "feedback-testing");
    await saveMemoryTopic(project, {
      ...sample,
      description: "Updated hook",
      expectedVersion: withUnknown.version,
    });
    const updatedRaw = await readFile(topicFile, "utf8");
    expect(updatedRaw).toContain('owner: "maintainer"');
    expect(updatedRaw).toContain("source: imported");
    expect(updatedRaw).toContain('description: "Updated hook"');

    const snapshot = await readMemoryIndexSnapshot(project);
    expect(snapshot.topics).toHaveLength(1);
    expect(snapshot.text).toContain("Updated hook");
    await deleteMemoryTopic(project, { name: "feedback-testing", expectedVersion: (await readMemoryTopic(project, "feedback-testing")).version });
    expect(await listMemoryTopics(project)).toEqual([]);
    expect(await readFile(project.indexFile, "utf8")).toBe("");
    await expect(readMemoryTopic(project, "feedback-testing")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      saveMemoryTopic(project, { ...sample, body: "Authorization: Bearer abcdefghijklmnopqrstuvwxyz", expectedVersion: null }),
    ).rejects.toThrow(/Refusing to save/u);
    if (process.platform !== "win32") {
      expect((await stat(project.projectDir)).mode & 0o777).toBe(0o700);
      expect((await stat(topicFile).catch(() => undefined))).toBeUndefined();
    }
  });

  test("rejects a write that would push the generated index over its read limit", async () => {
    const { home, cwd } = await workspaceWithGit();
    const project = await resolveMemoryProject(home, cwd);
    await mkdir(project.projectDir, { recursive: true });
    for (let number = 0; number < 60; number++) {
      const name = `topic-${number}`;
      const body = "fact";
      await writeFile(
        join(project.projectDir, `${name}.md`),
        renderMemoryMarkdown(
          {
            name,
            title: `Topic ${number}`,
            description: "あ".repeat(140),
            type: "project",
            body,
            modified: `2026-12-17T00:${String(number).padStart(2, "0")}:00.000Z`,
          },
        ),
      );
    }
    await expect(saveMemoryTopic(project, { ...sample, name: "extra", expectedVersion: null })).rejects.toMatchObject({
      code: "LIMIT",
    });
    const snapshot = await readMemoryIndexSnapshot(project);
    expect(snapshot.truncated).toBe(true);
    expect(utf8ByteLength(snapshot.rawText)).toBeGreaterThan(MEMORY_INDEX_MAX_BYTES);
  });

  test("applies extraction changes only against the expected snapshot", async () => {
    const { home, cwd } = await workspaceWithGit();
    const project = await resolveMemoryProject(home, cwd);
    const empty = await snapshotMemory(project);
    const applied = await applyExtractionChanges(project, empty, [sample]);
    expect(applied.saved).toEqual(["feedback-testing"]);
    const after = await snapshotMemory(project);
    expect(after).not.toBe(empty);
    const same = await applyExtractionChanges(project, after, [sample]);
    expect(same.saved).toEqual([]);
    expect(same.unchanged).toEqual(["feedback-testing"]);
    await expect(
      applyExtractionChanges(project, empty, [{ ...sample, name: "other" }]),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(applyExtractionChanges(project, after, [sample, sample])).rejects.toMatchObject({ code: "INVALID" });
    const saved = await readMemoryTopic(project, "feedback-testing");
    expect(saved.title).toBe(sample.title);
    await recordMemoryExtractionOutcome(project, {
      at: "2026-12-17T00:00:00.000Z",
      outcome: "saved",
      saved: ["feedback-testing"],
      usage: { inputTokens: 10, outputTokens: 5 },
    });
    expect((await readMemoryProjectState(project)).lastExtraction?.outcome).toBe("saved");
  });

  test("protects concurrent writers with the project lock", async () => {
    const { home, cwd } = await workspaceWithGit();
    const project = await resolveMemoryProject(home, cwd);
    await saveMemoryTopic(project, { ...sample, expectedVersion: null });
    const version = (await readMemoryTopic(project, sample.name)).version;
    const results = await Promise.allSettled([
      saveMemoryTopic(project, { ...sample, description: "one", expectedVersion: version }),
      saveMemoryTopic(project, { ...sample, description: "two", expectedVersion: version }),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    expect((await readMemoryTopic(project, sample.name)).version).toBeString();
  });
});

describe("memory RPC", () => {
  class FakeServer {
    readonly handlers = new Map<string, (input: unknown, context: PluginHandlerContext) => unknown>();

    handle(contract: { name: string }, handler: (input: unknown, context: PluginHandlerContext) => unknown): void {
      this.handlers.set(contract.name, handler);
    }
  }

  const contextFor = (agent: Record<string, unknown> | null): PluginHandlerContext =>
    ({
      paseo: {
        agents: {
          ref: () => ({
            refresh: async () => (agent === null ? null : { agent }),
          }),
        },
      },
    }) as unknown as PluginHandlerContext;

  test("serves views, edits, settings, and agent guards", async () => {
    const { home, cwd } = await workspaceWithGit();
    const server = new FakeServer();
    const directory = new MemoryProjectDirectory();
    registerMemoryUi(server as unknown as PluginServerContext, directory, { PASEO_HARNESS_HOME: home });
    const call = (name: string, input: unknown, agent: Record<string, unknown> | null) => {
      const handler = server.handlers.get(name);
      if (handler === undefined) throw new Error(`missing handler ${name}`);
      return handler(input, contextFor(agent)) as Promise<any>;
    };
    const agent = { provider: "paseo-harness", cwd, labels: {} };
    const view = await call("memory.view", { agentId: "agent-1" }, agent);
    expect(view.projectKey).toBe((await resolveMemoryProject(home, cwd)).key);
    expect(view.topics).toEqual([]);
    expect(view.settings.values).toEqual({ autoMemoryEnabled: true, autoExtractEnabled: true });
    const saved = await call(
      "memory.save",
      { agentId: "agent-1", ...sample, expectedVersion: null },
      agent,
    );
    expect(saved.topics).toHaveLength(1);
    const read = await call("memory.read", { agentId: "agent-1", name: sample.name }, agent);
    expect(read.topic.body).toBe(sample.body);
    await expect(
      call("memory.save", { agentId: "agent-1", ...sample, description: "stale", expectedVersion: "bad" }, agent),
    ).rejects.toBeInstanceOf(MemoryStoreError);
    const toggled = await call(
      "memory.settings",
      { agentId: "agent-1", autoExtractEnabled: false, expectedRevision: saved.settings.revision },
      agent,
    );
    expect(toggled.settings.values.autoExtractEnabled).toBe(false);
    const deleted = await call(
      "memory.delete",
      { agentId: "agent-1", name: sample.name, expectedVersion: saved.topics[0].version },
      agent,
    );
    expect(deleted.topics).toEqual([]);
    await expect(call("memory.view", { agentId: "agent-1" }, null)).rejects.toThrow(/not available/u);
    await expect(call("memory.view", { agentId: "agent-1" }, { ...agent, provider: "claude" })).rejects.toThrow(
      /paseo-harness agents only/u,
    );
    await expect(
      call("memory.view", { agentId: "agent-1" }, { ...agent, labels: { "paseo-harness.depth": "1" } }),
    ).rejects.toThrow(/child agents/u);
    await expect(call("memory.save", { agentId: "agent-1", ...sample, name: "../escape", expectedVersion: null }, agent)).rejects.toThrow();

    const global = await call("memory.global.settings", {}, agent);
    expect(global.values).toEqual({ autoMemoryEnabled: true, autoExtractEnabled: false });
    const globalSaved = await call(
      "memory.global.apply",
      { autoMemoryEnabled: false, expectedRevision: global.revision },
      agent,
    );
    expect(globalSaved.values).toEqual({ autoMemoryEnabled: false, autoExtractEnabled: false });
    await expect(
      call("memory.global.apply", { autoExtractEnabled: false, expectedRevision: global.revision }, agent),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
});
