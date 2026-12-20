/**
 * Pure rules for auto memory shared by the Bundle, the Provider Plugin server, and the Memory panel.
 * This module must stay free of Node and React imports so both server and client builds can use it.
 */

export const MEMORY_TYPES = ["user", "feedback", "project", "reference"] as const;
export type MemoryType = (typeof MEMORY_TYPES)[number];

export const MEMORY_INDEX_NAME = "MEMORY.md";
export const MEMORY_INDEX_MAX_LINES = 200;
export const MEMORY_INDEX_MAX_BYTES = 25_000;
export const MEMORY_MAX_TOPICS = 200;
export const MEMORY_TOPIC_MAX_BYTES = 32_000;
export const MEMORY_BODY_MAX_BYTES = 24_000;
export const MEMORY_TITLE_MAX_CHARS = 120;
export const MEMORY_DESCRIPTION_MAX_CHARS = 240;
export const MEMORY_NAME_MAX_CHARS = 64;

export const DEFAULT_MEMORY_SETTINGS: MemorySettingsValues = {
  autoMemoryEnabled: true,
  autoExtractEnabled: false,
};

export interface MemorySettingsValues {
  autoMemoryEnabled: boolean;
  autoExtractEnabled: boolean;
}

export interface MemoryTopicFields {
  name: string;
  title?: string;
  description: string;
  type: MemoryType;
  body: string;
}

export interface MemoryTopicFrontmatter extends MemoryTopicFields {
  modified: string;
}

export interface MemoryParsedFrontmatter {
  name?: string;
  title?: string;
  description?: string;
  type?: string;
  modified?: string;
  body: string;
  unknownTop: string[];
  unknownMeta: string[];
  hasFrontmatter: boolean;
}

export interface MemoryTopicSummary {
  name: string;
  title?: string;
  description: string;
  type: MemoryType;
  modified: string;
  version: string;
  bytes: number;
}

export interface MemoryTopicDetail extends MemoryTopicSummary {
  body: string;
}

export interface MemoryExtractionUsage {
  inputTokens: number;
  outputTokens: number;
  cachedTokens?: number;
  reasoningTokens?: number;
}

export type MemoryExtractionOutcomeKind = "saved" | "nothing" | "skipped" | "error";

export interface MemoryExtractionDroppedTurns {
  from: number;
  to: number;
}

export interface MemoryExtractionOutcome {
  at: string;
  outcome: MemoryExtractionOutcomeKind;
  message?: string;
  saved?: string[];
  usage?: MemoryExtractionUsage;
  attempts?: number;
  finish?: string;
  droppedTurns?: MemoryExtractionDroppedTurns;
}

export interface MemoryExtractionEditChange {
  readonly old_text: string;
  readonly new_text: string;
}

export interface ExtractionCreateOperation extends MemoryTopicFields {
  readonly op: "create";
}

export interface ExtractionEditOperation {
  readonly op: "edit";
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly type?: MemoryType;
  readonly edits: readonly MemoryExtractionEditChange[];
}

export interface ExtractionReplaceOperation extends MemoryTopicFields {
  readonly op: "replace";
}

export type MemoryExtractionOperation =
  | ExtractionCreateOperation
  | ExtractionEditOperation
  | ExtractionReplaceOperation;

export const MEMORY_EXTRACTION_CONFLICT_MESSAGE = "Auto memory changed while the extraction was running.";

/** What an agent reports about its background auto-save extraction for the chat footer card. */
export interface MemoryExtractionState {
  running: boolean;
  /** The latest recorded extraction outcome, when there is one. */
  last?: MemoryExtractionOutcome;
  /** Set when the latest extraction failed or was skipped because auto memory changed meanwhile. */
  error?: string;
}

/** The auto memory state an agent reports for the Memory panel and the chat footer card. */
export interface AgentMemoryState {
  projectKey: string;
  extraction?: MemoryExtractionState;
}

export interface MemoryProjectState {
  lastExtraction?: MemoryExtractionOutcome;
}

export interface MemoryIndexSnapshot {
  topics: MemoryTopicSummary[];
  /** The generated index before any read-time truncation. */
  rawText: string;
  /** The index as shown to the model, truncated to the read limits with a warning when needed. */
  text: string;
  lines: number;
  bytes: number;
  rawLines: number;
  rawBytes: number;
  truncated: boolean;
}

export const EXTRACTION_MAX_TURN_BYTES = 16_000;
export const EXTRACTION_MAX_INDEX_BYTES = 8_000;
export const EXTRACTION_MAX_EXISTING_BODY_BYTES = 16_000;
export const EXTRACTION_MAX_OUTPUT_TOKENS = 4_096;
export const EXTRACTION_MAX_OPERATIONS = 4;
export const EXTRACTION_MAX_WRITE_BYTES = 6_000;
export const EXTRACTION_MAX_RESULT_BODY_BYTES = 8_000;
export const EXTRACTION_MAX_REPLACE_BODY_BYTES = 2_000;

const MEMORY_NAME = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/u;
const RESERVED_MEMORY_NAMES = new Set([
  "memory",
  "con",
  "prn",
  "aux",
  "nul",
  "com1",
  "com2",
  "com3",
  "com4",
  "com5",
  "com6",
  "com7",
  "com8",
  "com9",
  "lpt1",
  "lpt2",
  "lpt3",
  "lpt4",
  "lpt5",
  "lpt6",
  "lpt7",
  "lpt8",
  "lpt9",
]);

/** UTF-8 byte length without relying on Node or DOM globals. */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index++;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}

/** Truncate to at most `maxBytes` of UTF-8, never splitting a code point. */
export function truncateUtf8(text: string, maxBytes: number): { text: string; truncated: boolean } {
  if (maxBytes <= 0) return { text: "", truncated: text.length > 0 };
  if (utf8ByteLength(text) <= maxBytes) return { text, truncated: false };
  let bytes = 0;
  let end = 0;
  for (const char of text) {
    const width = utf8ByteLength(char);
    if (bytes + width > maxBytes) break;
    bytes += width;
    end += char.length;
  }
  return { text: text.slice(0, end), truncated: true };
}

/** Why a memory name is invalid, or undefined when it can name a topic file. */
export function memoryNameProblem(name: string): string | undefined {
  if (name === "") return "Enter a memory name.";
  if (name.length > MEMORY_NAME_MAX_CHARS) return `Use at most ${MEMORY_NAME_MAX_CHARS} characters for the memory name.`;
  if (!MEMORY_NAME.test(name))
    return "Use lowercase letters, digits, and hyphens, starting and ending with a letter or digit.";
  if (RESERVED_MEMORY_NAMES.has(name)) return `"${name}" is reserved by the memory store; choose another name.`;
  return undefined;
}

const SECRET_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: "private key", pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/u },
  { label: "API key", pattern: /\bsk-[A-Za-z0-9_-]{20,}\b/u },
  { label: "API key", pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/u },
  { label: "API key", pattern: /\b(?:AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,})\b/u },
  { label: "API key", pattern: /\b(?:xox[baprs]-[A-Za-z0-9-]{10,}|glpat-[A-Za-z0-9_-]{16,})\b/u },
  { label: "authorization header", pattern: /\bAuthorization\s*:\s*(?:Bearer|Basic|Token)\s+[A-Za-z0-9._~+/-]{12,}/iu },
  { label: "bearer token", pattern: /\bBearer\s+[A-Za-z0-9._~+/-]{20,}\b/u },
  {
    label: "credential",
    pattern: /\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|passwd|secret)\s*[:=]\s*["']?[A-Za-z0-9._~+/-]{12,}/iu,
  },
  { label: "credential", pattern: /(?:^|\n)\s*(?:export\s+)?[A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD)=[A-Za-z0-9._~+/-]{12,}/u },
];

/** A high-confidence secret pattern that a memory must not persist, or undefined. */
export function likelySecretLabel(text: string): string | undefined {
  for (const { label, pattern } of SECRET_PATTERNS) if (pattern.test(text)) return label;
  return undefined;
}

function singleLine(value: string, field: string, maxChars: number): string {
  const trimmed = value.trim();
  if (/[\r\n]/u.test(trimmed)) throw new Error(`${field} must be a single line.`);
  // Control characters other than tab have no place in frontmatter or an index line.
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(trimmed)) throw new Error(`${field} contains control characters.`);
  if ([...trimmed].length > maxChars) throw new Error(`${field} must be at most ${maxChars} characters.`);
  return trimmed;
}

/**
 * Validate and normalize the fields of one memory topic. Throws a user-facing Error; the store and
 * the extraction parser use the same rules.
 */
export function normalizeMemoryTopicFields(input: MemoryTopicFields): MemoryTopicFields {
  const nameProblem = memoryNameProblem(input.name);
  if (nameProblem !== undefined) throw new Error(nameProblem);
  if (!MEMORY_TYPES.includes(input.type)) {
    throw new Error(`Memory type must be one of ${MEMORY_TYPES.join(", ")}.`);
  }
  let title: string | undefined;
  if (input.title !== undefined) {
    const normalized = singleLine(input.title, "Title", MEMORY_TITLE_MAX_CHARS);
    if (normalized !== "") title = normalized;
  }
  const description = singleLine(input.description, "Description", MEMORY_DESCRIPTION_MAX_CHARS);
  if (description === "") throw new Error("Enter a one-line description for the memory.");
  const body = input.body.replace(/\r\n?/gu, "\n").trim();
  if (body === "") throw new Error("Enter the memory content.");
  if (utf8ByteLength(body) > MEMORY_BODY_MAX_BYTES) {
    throw new Error(`The memory body must be at most ${MEMORY_BODY_MAX_BYTES} bytes.`);
  }
  const secret = likelySecretLabel([title ?? "", description, body].join("\n"));
  if (secret !== undefined) {
    throw new Error(
      `Refusing to save a memory that looks like it contains a secret (${secret}). Store only a pointer such as a URL or ticket id instead.`,
    );
  }
  return {
    name: input.name,
    ...(title !== undefined ? { title } : {}),
    description,
    type: input.type,
    body,
  };
}

/** Render one topic Markdown file with the store-owned frontmatter, preserving unknown fields. */
export function renderMemoryMarkdown(
  fields: MemoryTopicFrontmatter,
  unknown: { unknownTop?: readonly string[]; unknownMeta?: readonly string[] } = {},
): string {
  const quoted = (value: string) => JSON.stringify(value);
  const lines = ["---", `name: ${quoted(fields.name)}`];
  if (fields.title !== undefined) lines.push(`title: ${quoted(fields.title)}`);
  lines.push(`description: ${quoted(fields.description)}`);
  for (const line of unknown.unknownTop ?? []) {
    if (line.trim() !== "") lines.push(line.replace(/\r$/u, ""));
  }
  lines.push("metadata:", `  type: ${quoted(fields.type)}`, `  modified: ${quoted(fields.modified)}`);
  for (const line of unknown.unknownMeta ?? []) {
    if (line.trim() === "") continue;
    const clean = line.replace(/\r$/u, "");
    lines.push(/^\s/u.test(clean) ? clean : `  ${clean}`);
  }
  lines.push("---", "", fields.body, "");
  return lines.join("\n");
}

function parseScalar(raw: string): string {
  const value = raw.trim();
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
    try {
      const parsed = JSON.parse(value);
      return typeof parsed === "string" ? parsed : value.slice(1, -1);
    } catch {
      return value.slice(1, -1);
    }
  }
  if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) return value.slice(1, -1).replace(/''/gu, "'");
  return value;
}

/** Parse a memory topic Markdown file. Unknown frontmatter lines are kept for round trips. */
export function parseMemoryMarkdown(raw: string): MemoryParsedFrontmatter {
  const normalized = raw.replace(/^\uFEFF/u, "").replace(/\r\n?/gu, "\n");
  if (!normalized.startsWith("---\n")) {
    return { body: normalized.trim(), unknownTop: [], unknownMeta: [], hasFrontmatter: false };
  }
  const end = normalized.indexOf("\n---", 4);
  if (end < 0) {
    return { body: normalized.trim(), unknownTop: [], unknownMeta: [], hasFrontmatter: false };
  }
  const closingEnd = normalized.indexOf("\n", end + 4);
  const front = normalized.slice(4, end);
  const body = (closingEnd < 0 ? "" : normalized.slice(closingEnd + 1)).trim();
  const parsed: MemoryParsedFrontmatter = {
    body,
    unknownTop: [],
    unknownMeta: [],
    hasFrontmatter: true,
  };
  let inMetadata = false;
  for (const line of front.split("\n")) {
    if (line.trim() === "") continue;
    if (inMetadata) {
      if (/^\s/u.test(line)) {
        const trimmed = line.trim();
        if (trimmed.startsWith("type:")) parsed.type = parseScalar(trimmed.slice(5));
        else if (trimmed.startsWith("modified:")) parsed.modified = parseScalar(trimmed.slice(9));
        else parsed.unknownMeta.push(line);
        continue;
      }
      inMetadata = false;
    }
    if (/^\s/u.test(line)) {
      parsed.unknownTop.push(line);
      continue;
    }
    if (line.startsWith("metadata:")) {
      inMetadata = true;
      continue;
    }
    const match = /^([A-Za-z0-9_-]+):\s*(.*)$/u.exec(line);
    if (match === null) {
      parsed.unknownTop.push(line);
      continue;
    }
    const [, key, rest] = match;
    const value = parseScalar(rest ?? "");
    switch (key) {
      case "name":
        parsed.name = value;
        break;
      case "title":
        if (value !== "") parsed.title = value;
        break;
      case "description":
        parsed.description = value;
        break;
      case "type":
        if (parsed.type === undefined) parsed.type = value;
        break;
      case "modified":
        if (parsed.modified === undefined) parsed.modified = value;
        break;
      default:
        parsed.unknownTop.push(line);
        break;
    }
  }
  return parsed;
}

/** One generated index line for a topic. */
export function memoryIndexLine(topic: Pick<MemoryTopicFields, "name" | "title" | "description">): string {
  const clean = (value: string) =>
    value
      .replace(/[\r\n]+/gu, " ")
      .replace(/[[\]]/gu, (char) => (char === "[" ? "(" : ")"))
      .trim();
  return `- [${clean(topic.title ?? topic.name)}](${topic.name}.md) — ${clean(topic.description)}`;
}

/** The generated index body for the topics, in the order given. */
export function renderMemoryIndex(
  topics: ReadonlyArray<Pick<MemoryTopicFields, "name" | "title" | "description"> & { modified?: string }>,
): string {
  const sorted = [...topics].sort((left, right) => {
    if (left.modified && right.modified && left.modified !== right.modified) return right.modified.localeCompare(left.modified);
    return left.name.localeCompare(right.name);
  });
  return sorted.map(memoryIndexLine).join("\n");
}

/** Why generated index text exceeds its read limits, or undefined when it fits. */
export function memoryIndexLimitProblem(text: string): string | undefined {
  if (text === "") return undefined;
  const lineCount = text.split("\n").length;
  const byteCount = utf8ByteLength(text);
  if (lineCount > MEMORY_INDEX_MAX_LINES || byteCount > MEMORY_INDEX_MAX_BYTES) {
    return `The auto memory index would have ${lineCount} lines and ${byteCount} bytes, over its ${MEMORY_INDEX_MAX_LINES}-line / ${MEMORY_INDEX_MAX_BYTES}-byte read limit. Shorten descriptions or remove memories.`;
  }
  return undefined;
}

export interface TruncatedMemoryIndex {
  text: string;
  truncated: boolean;
  lines: number;
  bytes: number;
  rawLines: number;
  rawBytes: number;
}

/** Truncate index text to the line and byte read limits, appending a warning when anything was dropped. */
export function truncateMemoryIndex(raw: string): TruncatedMemoryIndex {
  const trimmed = raw.trim();
  const rawLines = trimmed === "" ? 0 : trimmed.split("\n").length;
  const rawBytes = utf8ByteLength(trimmed);
  if (rawLines <= MEMORY_INDEX_MAX_LINES && rawBytes <= MEMORY_INDEX_MAX_BYTES) {
    return { text: trimmed, truncated: false, lines: rawLines, bytes: rawBytes, rawLines, rawBytes };
  }
  let kept = trimmed.split("\n").slice(0, MEMORY_INDEX_MAX_LINES).join("\n");
  if (utf8ByteLength(kept) > MEMORY_INDEX_MAX_BYTES) {
    const prefix = truncateUtf8(kept, MEMORY_INDEX_MAX_BYTES).text;
    const newline = prefix.lastIndexOf("\n");
    kept = newline > 0 ? prefix.slice(0, newline) : prefix;
  }
  const reason =
    rawLines > MEMORY_INDEX_MAX_LINES && rawBytes > MEMORY_INDEX_MAX_BYTES
      ? `${rawLines} lines and ${rawBytes} bytes`
      : rawLines > MEMORY_INDEX_MAX_LINES
        ? `${rawLines} lines (limit ${MEMORY_INDEX_MAX_LINES})`
        : `${rawBytes} bytes (limit ${MEMORY_INDEX_MAX_BYTES})`;
  return {
    text: `${kept}\n\n> WARNING: ${MEMORY_INDEX_NAME} has ${reason}. Only part of it was loaded. Keep index entries to one line and move detail into topic files.`,
    truncated: true,
    lines: kept === "" ? 0 : kept.split("\n").length,
    bytes: utf8ByteLength(kept),
    rawLines,
    rawBytes,
  };
}
