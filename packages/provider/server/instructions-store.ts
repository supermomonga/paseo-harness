import { createHash, randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, readFile, realpath, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { GLOBAL_INSTRUCTIONS_MAX_BYTES, globalInstructionsProblem, type GlobalInstructionsView } from "../shared/instructions.js";

export type InstructionsStoreErrorCode = "CONFLICT" | "LIMIT" | "LINK" | "NOT_FILE";

/** A global AGENTS.md failure whose message is written for the settings screen. */
export class InstructionsStoreError extends Error {
  constructor(
    readonly code: InstructionsStoreErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "InstructionsStoreError";
  }
}

const MISSING = "missing";
const hash = (raw: Buffer) => createHash("sha256").update(raw).digest("hex");

interface InstructionTarget {
  /** The file to read and write; a final symlink is followed so a dotfiles link stays a link. */
  readonly path: string;
  /** The mode to give a new file, or the target's mode to keep. */
  readonly mode?: number;
}

/** The Harness Home's AGENTS.md is the only file this editor reads and writes. */
export const globalInstructionsPath = (home: string): string => join(home, "AGENTS.md");

/** Resolves the real file behind an existing entry, or undefined when there is none. */
async function resolveTarget(entry: string): Promise<InstructionTarget | undefined> {
  let info;
  try {
    info = await lstat(entry);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  if (info.isSymbolicLink()) {
    let target: string;
    try {
      target = await realpath(entry);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        throw new InstructionsStoreError(
          "LINK",
          "Global AGENTS.md is a symbolic link whose target does not exist. Fix or remove the link, then try again.",
        );
      throw error;
    }
    const targetInfo = await stat(target).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT")
        throw new InstructionsStoreError(
          "LINK",
          "Global AGENTS.md is a symbolic link whose target does not exist. Fix or remove the link, then try again.",
        );
      throw error;
    });
    if (!targetInfo.isFile())
      throw new InstructionsStoreError("NOT_FILE", "Global AGENTS.md points to something that is not a regular file.");
    return { path: target, mode: targetInfo.mode & 0o777 };
  }
  if (!info.isFile())
    throw new InstructionsStoreError("NOT_FILE", "The Harness Home's AGENTS.md is not a regular file.");
  return { path: entry, mode: info.mode & 0o777 };
}

export async function readGlobalInstructions(home: string): Promise<GlobalInstructionsView> {
  const entry = globalInstructionsPath(home);
  const target = await resolveTarget(entry);
  if (target === undefined)
    return { path: entry, content: "", revision: MISSING, exists: false, bytes: 0, maxBytes: GLOBAL_INSTRUCTIONS_MAX_BYTES };
  const raw = await readFile(target.path);
  return {
    path: entry,
    content: raw.toString("utf8"),
    revision: hash(raw),
    exists: true,
    bytes: raw.length,
    maxBytes: GLOBAL_INSTRUCTIONS_MAX_BYTES,
  };
}

/**
 * Replaces the Harness Home's AGENTS.md after checking the revision the editor read. Empty text
 * removes the file; a symlinked file is written through to its target so the link stays a link.
 */
export async function writeGlobalInstructions(
  home: string,
  content: string,
  expectedRevision: string,
): Promise<GlobalInstructionsView> {
  const entry = globalInstructionsPath(home);
  const problem = globalInstructionsProblem(content);
  if (problem !== undefined) throw new InstructionsStoreError("LIMIT", problem);
  const target = await resolveTarget(entry);
  const current = target === undefined ? MISSING : hash(await readFile(target.path));
  if (current !== expectedRevision)
    throw new InstructionsStoreError(
      "CONFLICT",
      "Global AGENTS.md changed after the editor loaded it. Close and reopen the editor to load the current text, then try again.",
    );
  if (content.trim() === "") {
    if (target !== undefined)
      await unlink(entry).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
    return readGlobalInstructions(home);
  }
  const destination = target?.path ?? entry;
  await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
  await writeAtomic(destination, content, target?.mode ?? 0o600);
  return readGlobalInstructions(home);
}

/** Atomic replacement in the file's directory, keeping its mode. */
async function writeAtomic(path: string, contents: string, mode: number): Promise<void> {
  const temporary = `${path}.tmp-${process.pid}-${randomUUID()}`;
  try {
    await writeFile(temporary, contents, { encoding: "utf8", mode, flag: "wx" });
    await chmod(temporary, mode).catch(() => {});
    try {
      await rename(temporary, path);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (process.platform !== "win32" || (code !== "EEXIST" && code !== "EPERM")) throw error;
      await rm(path, { force: true });
      await rename(temporary, path);
    }
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}
