import { createHash, randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, open, readFile, readdir, realpath, rename, rm, stat, unlink, utimes, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import {
  DEFAULT_MEMORY_SETTINGS,
  EXTRACTION_MAX_OPERATIONS,
  MEMORY_INDEX_NAME,
  MEMORY_MAX_TOPICS,
  MEMORY_TOPIC_MAX_BYTES,
  MEMORY_TYPES,
  memoryIndexLimitProblem,
  memoryNameProblem,
  normalizeMemoryTopicFields,
  parseMemoryMarkdown,
  renderMemoryIndex,
  renderMemoryMarkdown,
  truncateMemoryIndex,
  type MemoryExtractionOutcome,
  type MemoryIndexSnapshot,
  type MemoryProjectState,
  type MemorySettingsValues,
  type MemoryTopicDetail,
  type MemoryTopicFields,
  type MemoryTopicSummary,
  type MemoryType,
} from "../shared/memory-rules.js";

export type MemoryStoreErrorCode =
  | "INVALID"
  | "INVALID_NAME"
  | "NOT_FOUND"
  | "EXISTS"
  | "CONFLICT"
  | "LIMIT"
  | "BUSY"
  | "INVALID_FILE"
  | "SETTINGS_INVALID";

export class MemoryStoreError extends Error {
  constructor(
    readonly code: MemoryStoreErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "MemoryStoreError";
  }
}

export interface MemoryProject {
  readonly home: string;
  readonly key: string;
  readonly cwd: string;
  readonly canonicalRoot: string;
  readonly memoryRoot: string;
  readonly projectDir: string;
  readonly indexFile: string;
  readonly lockFile: string;
  readonly stateFile: string;
}

export interface MemorySettingsRead {
  values: MemorySettingsValues;
  revision: string;
  warning?: string;
}

interface StoredTopic {
  readonly file: string;
  readonly summary: MemoryTopicSummary;
  readonly detail: MemoryTopicDetail;
  readonly unknownTop: string[];
  readonly unknownMeta: string[];
}

const MAX_LOCK_WAIT_MS = 2_000;
const LOCK_RETRY_MS = 25;
const LOCK_STALE_MS = 60_000;
const LOCK_HEARTBEAT_MS = 10_000;

const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const sha256 = (value: string) => hash(value);

const delay = (ms: number) => new Promise<void>((resolveDelay) => setTimeout(resolveDelay, ms));

async function privateDirectory(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  await chmod(path, 0o700).catch(() => {});
}

/** Atomic replacement inside one directory, preserving private permissions. */
async function writeAtomic(path: string, contents: string, mode = 0o600): Promise<void> {
  await privateDirectory(dirname(path));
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

function normalizedPathForHash(path: string): string {
  const normalized = path.replace(/\\/gu, "/").normalize("NFC");
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

/** A deterministic, collision-resistant directory key for a canonical project root. */
export function projectKeyForRoot(root: string): string {
  const normalized = normalizedPathForHash(root);
  const readable = normalized
    .replace(/[^A-Za-z0-9_-]+/gu, "-")
    .replace(/-+/gu, "-")
    .replace(/^[-_]+|[-_]+$/gu, "")
    .slice(0, 80) || "project";
  return `--${readable}-${hash(normalized).slice(0, 10)}--`;
}

/** The canonical repository root shared by linked worktrees, or the canonical cwd outside git. */
export async function canonicalMemoryRoot(cwd: string): Promise<string> {
  const canonical = await realpath(cwd).catch(() => resolve(cwd));
  let directory = canonical;
  for (;;) {
    const marker = join(directory, ".git");
    try {
      const info = await stat(marker);
      if (info.isDirectory()) return directory;
      if (info.isFile()) {
        const raw = await readFile(marker, "utf8");
        const match = /^gitdir:\s*(.+)$/mu.exec(raw);
        if (match?.[1]) {
          const gitdir = resolve(directory, match[1].trim());
          try {
            const common = (await readFile(join(gitdir, "commondir"), "utf8")).trim();
            const commonDir = resolve(gitdir, common);
            if (commonDir.endsWith("/.git") || commonDir.endsWith("\\.git")) return dirname(commonDir);
          } catch {
            // A submodule or standalone gitfile keeps its own checkout as the project root.
          }
        }
        return directory;
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") break;
    }
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  return canonical;
}

/** A project's memory paths under one Harness Home. */
export function memoryProjectForKey(home: string, key: string, cwd: string, canonicalRoot = cwd): MemoryProject {
  if (!/^--[A-Za-z0-9_-]{1,80}-[0-9a-f]{10}--$/u.test(key)) {
    throw new MemoryStoreError("INVALID_NAME", `Invalid memory project key "${key}".`);
  }
  const memoryRoot = join(home, "memory");
  const projectDir = join(memoryRoot, "projects", key);
  return {
    home,
    key,
    cwd,
    canonicalRoot,
    memoryRoot,
    projectDir,
    indexFile: join(projectDir, MEMORY_INDEX_NAME),
    lockFile: join(memoryRoot, "locks", `${key}.lock`),
    stateFile: join(memoryRoot, "state", `${key}.json`),
  };
}

export async function resolveMemoryProject(home: string, cwd: string): Promise<MemoryProject> {
  const canonicalRoot = await canonicalMemoryRoot(cwd);
  const canonicalCwd = await realpath(cwd).catch(() => resolve(cwd));
  return memoryProjectForKey(home, projectKeyForRoot(canonicalRoot), canonicalCwd, canonicalRoot);
}

export async function ensureMemoryProject(project: MemoryProject): Promise<void> {
  await privateDirectory(join(project.memoryRoot, "projects"));
  await privateDirectory(project.projectDir);
  await privateDirectory(join(project.memoryRoot, "state"));
  await privateDirectory(join(project.memoryRoot, "locks"));
}

// --- settings and project state -------------------------------------------------------------

function parseSettings(raw: string): { values: MemorySettingsValues; warning?: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { values: { ...DEFAULT_MEMORY_SETTINGS }, warning: "settings.json is not valid JSON; defaults are in use." };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { values: { ...DEFAULT_MEMORY_SETTINGS }, warning: "settings.json is not an object; defaults are in use." };
  }
  const record = parsed as Record<string, unknown>;
  const readBoolean = (key: keyof MemorySettingsValues, fallback: boolean): { value: boolean; problem?: string } => {
    const value = record[key];
    if (value === undefined) return { value: fallback };
    if (typeof value !== "boolean") return { value: fallback, problem: `${key} must be true or false.` };
    return { value };
  };
  const autoMemory = readBoolean("autoMemoryEnabled", DEFAULT_MEMORY_SETTINGS.autoMemoryEnabled);
  const autoExtract = readBoolean("autoExtractEnabled", DEFAULT_MEMORY_SETTINGS.autoExtractEnabled);
  const problem = autoMemory.problem ?? autoExtract.problem;
  return {
    values: { autoMemoryEnabled: autoMemory.value, autoExtractEnabled: autoExtract.value },
    ...(problem !== undefined ? { warning: `settings.json is invalid (${problem}); defaults are in use.` } : {}),
  };
}

export async function readMemorySettings(home: string): Promise<MemorySettingsRead> {
  const path = join(home, "memory", "settings.json");
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { values: { ...DEFAULT_MEMORY_SETTINGS }, revision: "missing" };
    }
    throw error;
  }
  const parsed = parseSettings(raw);
  return {
    values: parsed.values,
    revision: sha256(raw),
    ...(parsed.warning !== undefined ? { warning: parsed.warning } : {}),
  };
}

export async function writeMemorySettings(
  home: string,
  changes: Partial<MemorySettingsValues>,
  expectedRevision: string,
): Promise<MemorySettingsRead> {
  const path = join(home, "memory", "settings.json");
  await privateDirectory(join(home, "memory"));
  let raw: string | undefined;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const currentRevision = raw === undefined ? "missing" : sha256(raw);
  if (currentRevision !== expectedRevision) {
    throw new MemoryStoreError("CONFLICT", "The memory settings changed after this screen loaded them. Reload and try again.");
  }
  const current = raw === undefined ? { ...DEFAULT_MEMORY_SETTINGS } : parseSettings(raw).values;
  const next: MemorySettingsValues = {
    autoMemoryEnabled: changes.autoMemoryEnabled ?? current.autoMemoryEnabled,
    autoExtractEnabled: changes.autoExtractEnabled ?? current.autoExtractEnabled,
  };
  const contents = `${JSON.stringify(next, null, 2)}\n`;
  await writeAtomic(path, contents);
  return { values: next, revision: sha256(contents) };
}

export async function readMemoryProjectState(project: MemoryProject): Promise<MemoryProjectState> {
  let raw: string;
  try {
    raw = await readFile(project.stateFile, "utf8");
  } catch {
    return {};
  }
  try {
    const parsed = JSON.parse(raw) as { lastExtraction?: unknown };
    const last = parsed?.lastExtraction;
    if (last === null || typeof last !== "object" || Array.isArray(last)) return {};
    const value = last as Record<string, unknown>;
    if (typeof value.at !== "string" || typeof value.outcome !== "string") return {};
    if (!["saved", "nothing", "skipped", "error"].includes(value.outcome)) return {};
    const outcome: MemoryExtractionOutcome = {
      at: value.at,
      outcome: value.outcome as MemoryExtractionOutcome["outcome"],
      ...(typeof value.message === "string" ? { message: value.message } : {}),
      ...(Array.isArray(value.saved) && value.saved.every((item) => typeof item === "string")
        ? { saved: value.saved as string[] }
        : {}),
      ...(value.usage !== null && typeof value.usage === "object" && !Array.isArray(value.usage)
        ? {
            usage: {
              inputTokens: Number((value.usage as Record<string, unknown>).inputTokens) || 0,
              outputTokens: Number((value.usage as Record<string, unknown>).outputTokens) || 0,
              ...(typeof (value.usage as Record<string, unknown>).cachedTokens === "number"
                ? { cachedTokens: (value.usage as Record<string, unknown>).cachedTokens as number }
                : {}),
            },
          }
        : {}),
    };
    return { lastExtraction: outcome };
  } catch {
    return {};
  }
}

export async function recordMemoryExtractionOutcome(project: MemoryProject, outcome: MemoryExtractionOutcome): Promise<void> {
  await privateDirectory(join(project.memoryRoot, "state"));
  await writeAtomic(project.stateFile, `${JSON.stringify({ lastExtraction: outcome }, null, 2)}\n`);
}

// --- project lock ---------------------------------------------------------------------------

async function withProjectLock<T>(project: MemoryProject, task: () => Promise<T>): Promise<T> {
  await privateDirectory(join(project.memoryRoot, "locks"));
  const token = randomUUID();
  const deadline = Date.now() + MAX_LOCK_WAIT_MS;
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  for (;;) {
    try {
      handle = await open(project.lockFile, "wx", 0o600);
      await handle.writeFile(JSON.stringify({ token, pid: process.pid, time: Date.now() }));
      await handle.close();
      handle = undefined;
      break;
    } catch (error) {
      if (handle !== undefined) await handle.close().catch(() => {});
      handle = undefined;
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") throw error;
      const info = await stat(project.lockFile).catch(() => undefined);
      if (info !== undefined && Date.now() - info.mtimeMs > LOCK_STALE_MS) {
        await rm(project.lockFile, { force: true }).catch(() => {});
        continue;
      }
      if (Date.now() >= deadline) throw new MemoryStoreError("BUSY", "Auto memory is busy with another update. Try again in a moment.");
      await delay(LOCK_RETRY_MS);
    }
  }
  const heartbeat = setInterval(() => {
    const now = new Date();
    void utimes(project.lockFile, now, now).catch(() => {});
  }, LOCK_HEARTBEAT_MS);
  heartbeat.unref?.();
  try {
    return await task();
  } finally {
    clearInterval(heartbeat);
    try {
      const current = await readFile(project.lockFile, "utf8").catch(() => "");
      if (current.includes(token)) await unlink(project.lockFile).catch(() => {});
    } catch {
      // A lock already replaced or removed needs no cleanup.
    }
  }
}

// --- topics ---------------------------------------------------------------------------------

function normalizeFields(input: MemoryTopicFields): MemoryTopicFields {
  try {
    return normalizeMemoryTopicFields(input);
  } catch (error) {
    throw new MemoryStoreError("INVALID", error instanceof Error ? error.message : String(error));
  }
}

function topicSummary(input: {
  name: string;
  title?: string;
  description: string;
  type: MemoryType;
  modified: string;
  version: string;
  bytes: number;
}): MemoryTopicSummary {
  return {
    name: input.name,
    ...(input.title !== undefined ? { title: input.title } : {}),
    description: input.description,
    type: input.type,
    modified: input.modified,
    version: input.version,
    bytes: input.bytes,
  };
}

async function loadStoredTopics(project: MemoryProject): Promise<Map<string, StoredTopic>> {
  const result = new Map<string, StoredTopic>();
  let entries;
  try {
    entries = await readdir(project.projectDir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return result;
    throw error;
  }
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const file = entry.name;
    if (!file.endsWith(".md") || file.toLowerCase() === "memory.md" || file.startsWith(".")) continue;
    const name = file.slice(0, -3);
    if (memoryNameProblem(name) !== undefined) continue;
    const path = join(project.projectDir, file);
    try {
      const raw = await readFile(path, "utf8");
      const parsed = parseMemoryMarkdown(raw);
      if (!parsed.hasFrontmatter || parsed.name !== name || parsed.description === undefined) continue;
      if (parsed.type === undefined || !MEMORY_TYPES.includes(parsed.type as MemoryType)) continue;
      const fields = normalizeFields({
        name,
        ...(parsed.title !== undefined ? { title: parsed.title } : {}),
        description: parsed.description,
        type: parsed.type as MemoryType,
        body: parsed.body,
      });
      const info = await lstat(path);
      const fromFile = parsed.modified !== undefined ? new Date(parsed.modified) : undefined;
      const modified =
        fromFile !== undefined && !Number.isNaN(fromFile.getTime()) ? fromFile.toISOString() : info.mtime.toISOString();
      const version = sha256(raw);
      const bytes = Buffer.byteLength(raw, "utf8");
      const summary = topicSummary({
        name,
        ...(fields.title !== undefined ? { title: fields.title } : {}),
        description: fields.description,
        type: fields.type,
        modified,
        version,
        bytes,
      });
      result.set(name, {
        file: path,
        summary,
        detail: { ...summary, body: fields.body },
        unknownTop: parsed.unknownTop,
        unknownMeta: parsed.unknownMeta,
      });
    } catch {
      // Unreadable, invalid, or secret-bearing files are not part of the model's memory.
    }
  }
  return result;
}

function sortedSummaries(topics: Iterable<StoredTopic>): MemoryTopicSummary[] {
  return [...topics]
    .map((topic) => topic.summary)
    .sort((left, right) => {
      const byModified = right.modified.localeCompare(left.modified);
      return byModified !== 0 ? byModified : left.name.localeCompare(right.name);
    });
}

function snapshotOf(topics: Map<string, StoredTopic>): string {
  const lines = [...topics.values()]
    .sort((left, right) => left.summary.name.localeCompare(right.summary.name))
    .map((topic) => `${topic.summary.name}:${topic.summary.version}`);
  return sha256(lines.join("\n"));
}

/** The current content snapshot of every valid topic in this project. */
export async function snapshotMemory(project: MemoryProject): Promise<string> {
  return snapshotOf(await loadStoredTopics(project));
}

/** The generated index and topic summaries, with read-time truncation when the index is over limit. */
export async function readMemoryIndexSnapshot(project: MemoryProject): Promise<MemoryIndexSnapshot> {
  const stored = await loadStoredTopics(project);
  const topics = sortedSummaries(stored.values());
  const rawText = renderMemoryIndex(topics);
  const truncated = truncateMemoryIndex(rawText);
  return {
    topics,
    rawText,
    text: truncated.text,
    lines: truncated.lines,
    bytes: truncated.bytes,
    rawLines: truncated.rawLines,
    rawBytes: truncated.rawBytes,
    truncated: truncated.truncated,
  };
}

export async function listMemoryTopics(project: MemoryProject): Promise<MemoryTopicSummary[]> {
  const stored = await loadStoredTopics(project);
  return sortedSummaries(stored.values());
}

export async function readMemoryTopic(project: MemoryProject, name: string): Promise<MemoryTopicDetail> {
  const problem = memoryNameProblem(name);
  if (problem !== undefined) throw new MemoryStoreError("INVALID_NAME", problem);
  const stored = await loadStoredTopics(project);
  const topic = stored.get(name);
  if (topic === undefined) throw new MemoryStoreError("NOT_FOUND", `No memory named "${name}" exists.`);
  return topic.detail;
}

export interface SaveMemoryInput extends MemoryTopicFields {
  /** null creates a new topic; a version string updates the topic previously read at that version. */
  expectedVersion: string | null;
}

export interface DeleteMemoryInput {
  name: string;
  expectedVersion: string;
}

export interface MemoryMutationResult {
  readonly saved: string[];
  readonly deleted: string[];
  readonly snapshot: string;
}

export async function saveMemoryTopic(project: MemoryProject, input: SaveMemoryInput): Promise<MemoryMutationResult> {
  const nameProblem = memoryNameProblem(input.name);
  if (nameProblem !== undefined) throw new MemoryStoreError("INVALID_NAME", nameProblem);
  const fields = normalizeFields(input);
  return withProjectLock(project, async () => {
    await ensureMemoryProject(project);
    const stored = await loadStoredTopics(project);
    const existing = stored.get(fields.name);
    const path = join(project.projectDir, `${fields.name}.md`);
    if (input.expectedVersion === null) {
      if (existing !== undefined || (await lstat(path).catch(() => undefined)) !== undefined) {
        throw new MemoryStoreError(
          "EXISTS",
          `A memory named "${fields.name}" already exists. Read it first and pass its version to update it.`,
        );
      }
    } else {
      if (existing === undefined) {
        throw new MemoryStoreError("NOT_FOUND", `No memory named "${fields.name}" exists to update.`);
      }
      if (existing.summary.version !== input.expectedVersion) {
        throw new MemoryStoreError(
          "CONFLICT",
          `The memory "${fields.name}" changed since it was read. Read it again before updating.`,
        );
      }
    }
    const modified = new Date().toISOString();
    const markdown = renderMemoryMarkdown(
      { ...fields, modified },
      {
        ...(existing !== undefined ? { unknownTop: existing.unknownTop, unknownMeta: existing.unknownMeta } : {}),
      },
    );
    if (Buffer.byteLength(markdown, "utf8") > MEMORY_TOPIC_MAX_BYTES) {
      throw new MemoryStoreError("LIMIT", `A memory topic must be at most ${MEMORY_TOPIC_MAX_BYTES} bytes.`);
    }
    const version = sha256(markdown);
    const summary = topicSummary({
      name: fields.name,
      ...(fields.title !== undefined ? { title: fields.title } : {}),
      description: fields.description,
      type: fields.type,
      modified,
      version,
      bytes: Buffer.byteLength(markdown, "utf8"),
    });
    const next = new Map(stored);
    next.set(fields.name, {
      file: path,
      summary,
      detail: { ...summary, body: fields.body },
      unknownTop: existing?.unknownTop ?? [],
      unknownMeta: existing?.unknownMeta ?? [],
    });
    if (next.size > MEMORY_MAX_TOPICS) {
      throw new MemoryStoreError("LIMIT", `There can be at most ${MEMORY_MAX_TOPICS} memory topics. Remove some before saving another.`);
    }
    const indexText = renderMemoryIndex(sortedSummaries(next.values()));
    const problem = memoryIndexLimitProblem(indexText);
    if (problem !== undefined) throw new MemoryStoreError("LIMIT", problem);
    await writeAtomic(path, markdown);
    await writeAtomic(project.indexFile, indexText);
    return { saved: [fields.name], deleted: [], snapshot: snapshotOf(next) };
  });
}

export async function deleteMemoryTopic(project: MemoryProject, input: DeleteMemoryInput): Promise<MemoryMutationResult> {
  const nameProblem = memoryNameProblem(input.name);
  if (nameProblem !== undefined) throw new MemoryStoreError("INVALID_NAME", nameProblem);
  return withProjectLock(project, async () => {
    await ensureMemoryProject(project);
    const stored = await loadStoredTopics(project);
    const existing = stored.get(input.name);
    if (existing === undefined) throw new MemoryStoreError("NOT_FOUND", `No memory named "${input.name}" exists.`);
    if (existing.summary.version !== input.expectedVersion) {
      throw new MemoryStoreError(
        "CONFLICT",
        `The memory "${input.name}" changed since it was read. Reload before deleting it.`,
      );
    }
    const next = new Map(stored);
    next.delete(input.name);
    const indexText = renderMemoryIndex(sortedSummaries(next.values()));
    const problem = memoryIndexLimitProblem(indexText);
    if (problem !== undefined) throw new MemoryStoreError("LIMIT", problem);
    await unlink(existing.file);
    await writeAtomic(project.indexFile, indexText);
    return { saved: [], deleted: [input.name], snapshot: snapshotOf(next) };
  });
}

export interface ExtractionUpsert extends MemoryTopicFields {}

export interface ExtractionApplyResult extends MemoryMutationResult {
  readonly changed: string[];
  readonly unchanged: string[];
}

/**
 * Apply extraction upserts only when memory is still at the snapshot the extraction read, folding
 * every validation and index check into one locked transaction.
 */
export async function applyExtractionChanges(
  project: MemoryProject,
  snapshot: string,
  upserts: readonly ExtractionUpsert[],
): Promise<ExtractionApplyResult> {
  if (upserts.length > EXTRACTION_MAX_OPERATIONS) {
    throw new MemoryStoreError("INVALID", `At most ${EXTRACTION_MAX_OPERATIONS} memories can be saved at once.`);
  }
  const normalized: MemoryTopicFields[] = [];
  const names = new Set<string>();
  for (const input of upserts) {
    const problem = memoryNameProblem(input.name);
    if (problem !== undefined) throw new MemoryStoreError("INVALID_NAME", problem);
    if (names.has(input.name)) throw new MemoryStoreError("INVALID", `The extraction returned "${input.name}" more than once.`);
    names.add(input.name);
    normalized.push(normalizeFields(input));
  }
  return withProjectLock(project, async () => {
    await ensureMemoryProject(project);
    const stored = await loadStoredTopics(project);
    if (snapshotOf(stored) !== snapshot) {
      throw new MemoryStoreError("CONFLICT", "Auto memory changed while the extraction was running.");
    }
    const changed: string[] = [];
    const unchanged: string[] = [];
    const next = new Map(stored);
    const pending = new Map<string, string>();
    const now = new Date().toISOString();
    for (const fields of normalized) {
      const existing = stored.get(fields.name);
      if (
        existing !== undefined &&
        existing.summary.title === fields.title &&
        existing.summary.description === fields.description &&
        existing.summary.type === fields.type &&
        existing.detail.body === fields.body
      ) {
        unchanged.push(fields.name);
        continue;
      }
      const markdown = renderMemoryMarkdown(
        { ...fields, modified: now },
        {
          ...(existing !== undefined ? { unknownTop: existing.unknownTop, unknownMeta: existing.unknownMeta } : {}),
        },
      );
      if (Buffer.byteLength(markdown, "utf8") > MEMORY_TOPIC_MAX_BYTES) {
        throw new MemoryStoreError("LIMIT", `A memory topic must be at most ${MEMORY_TOPIC_MAX_BYTES} bytes.`);
      }
      const version = sha256(markdown);
      const summary = topicSummary({
        name: fields.name,
        ...(fields.title !== undefined ? { title: fields.title } : {}),
        description: fields.description,
        type: fields.type,
        modified: now,
        version,
        bytes: Buffer.byteLength(markdown, "utf8"),
      });
      next.set(fields.name, {
        file: join(project.projectDir, `${fields.name}.md`),
        summary,
        detail: { ...summary, body: fields.body },
        unknownTop: existing?.unknownTop ?? [],
        unknownMeta: existing?.unknownMeta ?? [],
      });
      pending.set(fields.name, markdown);
      changed.push(fields.name);
    }
    if (next.size > MEMORY_MAX_TOPICS) {
      throw new MemoryStoreError("LIMIT", `There can be at most ${MEMORY_MAX_TOPICS} memory topics.`);
    }
    const indexText = renderMemoryIndex(sortedSummaries(next.values()));
    const problem = memoryIndexLimitProblem(indexText);
    if (problem !== undefined) throw new MemoryStoreError("LIMIT", problem);
    for (const [name, markdown] of pending) await writeAtomic(join(project.projectDir, `${name}.md`), markdown);
    if (pending.size > 0) await writeAtomic(project.indexFile, indexText);
    return {
      saved: changed,
      changed,
      unchanged,
      deleted: [],
      snapshot: snapshotOf(next),
    };
  });
}
