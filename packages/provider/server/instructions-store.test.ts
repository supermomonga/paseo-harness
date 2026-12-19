import { afterEach, describe, expect, test } from "bun:test";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { chmod, lstat, mkdtemp, readFile, rm, stat, symlink, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { GLOBAL_INSTRUCTIONS_MAX_BYTES, globalInstructionsProblem } from "../shared/instructions.js";
import { registerInstructionsUi } from "./instructions.js";
import {
  InstructionsStoreError,
  globalInstructionsPath,
  readGlobalInstructions,
  writeGlobalInstructions,
} from "./instructions-store.js";

const cleanups: string[] = [];
afterEach(async () => {
  for (const path of cleanups.splice(0)) await rm(path, { recursive: true, force: true });
});

async function tempHome(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "ph-instructions-"));
  cleanups.push(path);
  return path;
}

describe("global instructions store", () => {
  test("reads a missing file as empty and creates it on the first save", async () => {
    const home = await tempHome();
    const path = globalInstructionsPath(home);
    const initial = await readGlobalInstructions(home);
    expect(initial).toEqual({ path, content: "", revision: "missing", exists: false, bytes: 0, maxBytes: GLOBAL_INSTRUCTIONS_MAX_BYTES });

    const saved = await writeGlobalInstructions(home, "Use the team style guide.\n", "missing");
    expect(saved).toMatchObject({ path, content: "Use the team style guide.\n", exists: true, bytes: 26 });
    expect(saved.revision).not.toBe("missing");
    expect(await readFile(path, "utf8")).toBe("Use the team style guide.\n");
    if (process.platform !== "win32") expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  test("replaces the file, refuses stale screens, and keeps the file's mode", async () => {
    const home = await tempHome();
    const path = globalInstructionsPath(home);
    await writeFile(path, "old text\n");
    if (process.platform !== "win32") await chmod(path, 0o640);
    const before = await readGlobalInstructions(home);
    expect(before).toMatchObject({ content: "old text\n", exists: true });
    expect((await readGlobalInstructions(home)).revision).toBe(before.revision);

    const saved = await writeGlobalInstructions(home, "new text\n", before.revision);
    expect(saved.content).toBe("new text\n");
    expect(await readFile(path, "utf8")).toBe("new text\n");
    if (process.platform !== "win32") expect((await stat(path)).mode & 0o777).toBe(0o640);

    await expect(writeGlobalInstructions(home, "stale\n", before.revision)).rejects.toMatchObject(
      { code: "CONFLICT" },
    );
    expect(await readFile(path, "utf8")).toBe("new text\n");
  });

  test("removes the file when saved empty, including whitespace-only text", async () => {
    const home = await tempHome();
    const path = globalInstructionsPath(home);
    const created = await writeGlobalInstructions(home, "keep\n", "missing");
    const removed = await writeGlobalInstructions(home, "  \n\n", created.revision);
    expect(removed).toMatchObject({ path, content: "", exists: false, revision: "missing", bytes: 0 });
    expect(await lstat(path).catch(() => undefined)).toBeUndefined();
    // Removing an already missing file is harmless.
    const again = await writeGlobalInstructions(home, "", "missing");
    expect(again.exists).toBe(false);
    // Emptying an already empty file keeps the revision and creates nothing.
    await writeFile(path, "");
    const empty = await readGlobalInstructions(home);
    expect(empty).toMatchObject({ content: "", exists: true });
    const cleared = await writeGlobalInstructions(home, "", empty.revision);
    expect(cleared).toMatchObject({ exists: false, revision: "missing" });
    expect(await lstat(path).catch(() => undefined)).toBeUndefined();
  });

  test("writes through a symlink so a dotfiles link stays a link", async () => {
    const home = await tempHome();
    const dotfiles = join(await tempHome(), "agents", "AGENTS.md");
    await mkdir(dirname(dotfiles), { recursive: true });
    await writeFile(dotfiles, "from dotfiles\n");
    const path = globalInstructionsPath(home);
    await symlink(dotfiles, path);

    const before = await readGlobalInstructions(home);
    expect(before.content).toBe("from dotfiles\n");
    const saved = await writeGlobalInstructions(home, "edited through link\n", before.revision);
    expect(saved.content).toBe("edited through link\n");
    expect((await lstat(path)).isSymbolicLink()).toBe(true);
    expect(await readFile(dotfiles, "utf8")).toBe("edited through link\n");

    const removed = await writeGlobalInstructions(home, "", saved.revision);
    expect(removed.exists).toBe(false);
    expect(await lstat(path).catch(() => undefined)).toBeUndefined();
    expect(await readFile(dotfiles, "utf8")).toBe("edited through link\n");
  });

  test("refuses broken links and non-files with advice the user can act on", async () => {
    const home = await tempHome();
    const path = globalInstructionsPath(home);
    await symlink(join(home, "missing-target.md"), path);
    await expect(readGlobalInstructions(home)).rejects.toBeInstanceOf(InstructionsStoreError);
    await expect(readGlobalInstructions(home)).rejects.toMatchObject({ code: "LINK" });
    await expect(readGlobalInstructions(home)).rejects.toThrow(/symbolic link whose target does not exist/u);

    await rm(path);
    await mkdir(path);
    await expect(readGlobalInstructions(home)).rejects.toMatchObject({ code: "NOT_FILE" });
    await expect(writeGlobalInstructions(home, "", "missing")).rejects.toMatchObject({ code: "NOT_FILE" });
  });

  test("refuses text over dsh's user-global byte budget", async () => {
    const home = await tempHome();
    const path = globalInstructionsPath(home);
    const tooLong = "あ".repeat(Math.floor(GLOBAL_INSTRUCTIONS_MAX_BYTES / 3) + 1);
    expect(globalInstructionsProblem(tooLong)).toContain("bytes. dsh gives user-global instructions");
    expect(globalInstructionsProblem("short")).toBeUndefined();
    await expect(writeGlobalInstructions(home, tooLong, "missing")).rejects.toMatchObject({ code: "LIMIT" });
    expect(await lstat(path).catch(() => undefined)).toBeUndefined();
    // The limit counts UTF-8 bytes, and a file at the limit still fits.
    const fits = "a".repeat(GLOBAL_INSTRUCTIONS_MAX_BYTES);
    expect(globalInstructionsProblem(fits)).toBeUndefined();
    expect((await writeGlobalInstructions(home, fits, "missing")).bytes).toBe(GLOBAL_INSTRUCTIONS_MAX_BYTES);
  });
});

describe("global instructions RPC", () => {
  class FakeServer {
    readonly handlers = new Map<string, (input: unknown, context: PluginHandlerContext) => unknown>();

    handle(contract: { name: string }, handler: (input: unknown, context: PluginHandlerContext) => unknown): void {
      this.handlers.set(contract.name, handler);
    }
  }

  const context = {} as PluginHandlerContext;
  const call = (server: FakeServer, name: string, input: unknown) => {
    const handler = server.handlers.get(name);
    if (handler === undefined) throw new Error(`missing handler ${name}`);
    return handler(input, context) as Promise<any>;
  };

  test("serves the Harness Home's AGENTS.md and applies a revisioned write", async () => {
    const home = await tempHome();
    const server = new FakeServer();
    registerInstructionsUi(server as unknown as PluginServerContext, { PASEO_HARNESS_HOME: home });
    expect([...server.handlers.keys()].sort()).toEqual(["instructions.global.apply", "instructions.global.settings"]);

    const initial = await call(server, "instructions.global.settings", {});
    expect(initial).toEqual({
      path: join(home, "AGENTS.md"),
      content: "",
      revision: "missing",
      exists: false,
      bytes: 0,
      maxBytes: GLOBAL_INSTRUCTIONS_MAX_BYTES,
    });
    const saved = await call(server, "instructions.global.apply", { content: "Always answer briefly.\n", expectedRevision: "missing" });
    expect(saved).toMatchObject({ content: "Always answer briefly.\n", exists: true });
    expect(await readFile(join(home, "AGENTS.md"), "utf8")).toBe("Always answer briefly.\n");
    await expect(call(server, "instructions.global.apply", { content: "stale\n", expectedRevision: "missing" })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    const removed = await call(server, "instructions.global.apply", { content: "", expectedRevision: saved.revision });
    expect(removed.exists).toBe(false);
  });
});
