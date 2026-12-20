import type { ContentBlock, RequestUserInput } from "@deepseek-ai/dsh-llm";
import type { SessionEvent } from "@deepseek-ai/dsh-session";
import {
  EXTRACTION_MAX_INDEX_BYTES,
  EXTRACTION_MAX_OPERATIONS,
  EXTRACTION_MAX_REPLACE_BODY_BYTES,
  EXTRACTION_MAX_RESULT_BODY_BYTES,
  EXTRACTION_MAX_TURN_BYTES,
  EXTRACTION_MAX_WRITE_BYTES,
  MEMORY_DESCRIPTION_MAX_CHARS,
  MEMORY_TYPES,
  memoryNameProblem,
  normalizeMemoryTopicFields,
  truncateUtf8,
  utf8ByteLength,
  type MemoryExtractionEditChange,
  type MemoryExtractionOperation,
  type MemoryExtractionUsage,
  type MemoryTopicFields,
  type MemoryTopicSummary,
  type MemoryType,
} from "../../provider/shared/memory-rules.js";

export const MEMORY_EXTRACTION_PURPOSE = "paseo-memory-extraction" as const;
export const MEMORY_EXTRACTION_RECORD = "plugin:paseo-memory/extraction-request" as const;
export const MEMORY_EXTRACTION_RESULT_RECORD = "plugin:paseo-memory/extraction-result" as const;

export interface MemoryExtractionRequestRecord {
  readonly purpose: typeof MEMORY_EXTRACTION_PURPOSE;
  readonly turn: number;
  /** The first turn included in this range extraction. */
  readonly fromTurn?: number;
  readonly attempt: number;
  readonly provider: string;
  readonly model: string;
  readonly reasoningEffort?: string;
  readonly system: string;
  readonly messages: ReadonlyArray<{ readonly role: "user"; readonly content: ReadonlyArray<{ readonly type: "text"; readonly text: string }> }>;
  readonly maxTokens: number;
  readonly inputBytes: number;
}

export interface MemoryExtractionResultRecord {
  readonly turn: number;
  readonly fromTurn?: number;
  readonly attempt: number;
  readonly ok: boolean;
  readonly finish?: string;
  readonly error?: string;
  readonly responseText?: string;
  readonly saved?: string[];
  readonly unchanged?: string[];
  readonly usage?: MemoryExtractionUsage;
}

declare module "@deepseek-ai/dsh-session/types" {
  interface PluginRecordMap {
    "plugin:paseo-memory/extraction-request": MemoryExtractionRequestRecord;
    "plugin:paseo-memory/extraction-result": MemoryExtractionResultRecord;
  }
}

declare module "@deepseek-ai/dsh-llm/types" {
  interface LlmRequestPurposeMap {
    "paseo-memory-extraction": true;
  }
}

export interface ExtractionTurn {
  readonly text: string;
  readonly mainWroteMemory: boolean;
  readonly hasProse: boolean;
}

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (block !== null && typeof block === "object") {
      const record = block as { type?: unknown; text?: unknown };
      if (record.type === "text" && typeof record.text === "string") parts.push(record.text);
    }
  }
  return parts.join("\n");
}

function turnReasonKind(reason: unknown): string {
  if (typeof reason === "string") return reason;
  if (reason !== null && typeof reason === "object") {
    const value = reason as { kind?: unknown; type?: unknown };
    if (typeof value.kind === "string") return value.kind;
    if (typeof value.type === "string") return value.type;
  }
  return "unknown";
}

/** The highest completed turn number in the session events, or 0 when none completed. */
export function latestCompletedTurn(events: readonly SessionEvent[]): number {
  let latest = 0;
  for (const event of events) {
    if (event.type !== "turn/end") continue;
    const data = event.data as { turn?: unknown; reason?: unknown };
    if (typeof data.turn !== "number" || turnReasonKind(data.reason) !== "completed") continue;
    if (data.turn > latest) latest = data.turn;
  }
  return latest;
}

function truncateUtf8Tail(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  if (utf8ByteLength(text) <= maxBytes) return text;
  const chars = [...text];
  let bytes = 0;
  let start = chars.length;
  for (let index = chars.length - 1; index >= 0; index--) {
    const width = utf8ByteLength(chars[index]!);
    if (bytes + width > maxBytes) break;
    bytes += width;
    start = index;
  }
  let tail = chars.slice(start).join("");
  if (start > 0) {
    const newline = tail.indexOf("\n");
    if (newline >= 0 && newline < tail.length - 1) tail = tail.slice(newline + 1);
  }
  return tail;
}

/**
 * Collect the user prose, assistant prose, and tool names/outcomes of completed turns in
 * `(afterTurn, throughTurn]`. Runtime context, notices, tool arguments, and tool results are
 * deliberately excluded. When the range is larger than the input budget, older content is dropped
 * so the newest turns remain.
 */
export function scanExtractionRange(
  events: readonly SessionEvent[],
  afterTurn: number,
  throughTurn: number,
): ExtractionTurn {
  if (throughTurn <= afterTurn) return { text: "", mainWroteMemory: false, hasProse: false };
  let endIndex = -1;
  for (let index = 0; index < events.length; index++) {
    const event = events[index]!;
    if (event.type !== "turn/end") continue;
    const data = event.data as { turn?: unknown };
    if (data.turn === throughTurn) {
      endIndex = index;
      break;
    }
  }
  if (endIndex < 0) return { text: "", mainWroteMemory: false, hasProse: false };
  let boundary = 0;
  if (afterTurn > 0) {
    for (let index = endIndex; index >= 0; index--) {
      const event = events[index]!;
      if (event.type !== "turn/end") continue;
      const data = event.data as { turn?: unknown };
      if (typeof data.turn === "number" && data.turn <= afterTurn) {
        boundary = index + 1;
        break;
      }
    }
  }
  const lines: string[] = [];
  let hasProse = false;
  let mainWroteMemory = false;
  const calls = new Map<string, { name: string; failed?: boolean }>();
  const callOrder: string[] = [];
  const inRange = (value: unknown): value is number =>
    typeof value === "number" && value > afterTurn && value <= throughTurn;
  for (let index = boundary; index <= endIndex; index++) {
    const event = events[index]!;
    const data = event.data as Record<string, any>;
    switch (event.type as string) {
      case "user/message": {
        const source = (data.source as { kind?: unknown } | undefined)?.kind;
        if (source !== "user") break;
        const text = contentText(data.content).trim();
        if (text === "") break;
        hasProse = true;
        lines.push(`User:\n${text}`);
        break;
      }
      case "assistant/message": {
        if (!inRange(data.turn)) break;
        const text = contentText((data.message as { content?: unknown } | undefined)?.content).trim();
        if (text === "") break;
        hasProse = true;
        lines.push(`Assistant:\n${text}`);
        break;
      }
      case "tool/call": {
        if (!inRange(data.turn)) break;
        const callId = String(data.callId);
        const name = String(data.name);
        calls.set(callId, { name });
        callOrder.push(callId);
        break;
      }
      case "tool/result": {
        if (!inRange(data.turn)) break;
        const message = data.message as { toolCallId?: unknown; isError?: unknown } | undefined;
        const callId = String(message?.toolCallId ?? "");
        const call = calls.get(callId);
        if (call === undefined) break;
        call.failed = message?.isError === true;
        if ((call.name === "memory_save" || call.name === "memory_delete") && call.failed !== true) mainWroteMemory = true;
        break;
      }
      default:
        break;
    }
  }
  const toolLines: string[] = [];
  for (const callId of callOrder) {
    const call = calls.get(callId);
    if (call === undefined) continue;
    toolLines.push(`${call.name} (${call.failed === undefined ? "no result" : call.failed ? "failed" : "ok"})`);
  }
  if (toolLines.length > 0) lines.push(`Tools used:\n${toolLines.join(", ")}`);
  const raw = lines.join("\n\n");
  if (utf8ByteLength(raw) <= EXTRACTION_MAX_TURN_BYTES) {
    return { text: raw, mainWroteMemory, hasProse };
  }
  const marker = "[Earlier content was truncated.]\n\n";
  const tailBudget = Math.max(0, EXTRACTION_MAX_TURN_BYTES - utf8ByteLength(marker));
  const tail = truncateUtf8Tail(raw, tailBudget);
  return {
    text: tail === "" ? marker.trimEnd() : `${marker}${tail}`,
    mainWroteMemory,
    hasProse,
  };
}

export interface ExtractionTopicInput {
  readonly summary: MemoryTopicSummary;
  /** Present only when the full body fits the extraction input budget. */
  readonly body?: string;
}

export interface ExtractionPromptInput {
  readonly turnText: string;
  readonly indexText: string;
  readonly topics: readonly ExtractionTopicInput[];
}

const EXTRACTION_SYSTEM_PROMPT = `You maintain a coding agent's auto memory for one repository. Analyze the supplied completed conversation turns and decide what, if anything, should be saved as durable memories for future conversations. Do not call tools and do not investigate the codebase; use only the supplied conversation and existing memory.

Auto memory types:
- user: the user's role, expertise, responsibilities, and working preferences.
- feedback: corrections the user gave or non-obvious approaches they confirmed; include a **Why:** line and a **How to apply:** line in the body.
- project: ongoing work, goals, decisions, deadlines, or constraints that are not derivable from code or git history; convert relative dates to absolute dates. Do not record a per-run status log, metrics, wallet balances, commit hashes, run timestamps, session IDs, or other ephemeral details; write only durable goals, decisions, and constraints.
- reference: where to find information outside the project, such as an issue tracker, dashboard, or documentation URL.

Save only facts that will help a future conversation. Most turns save nothing. Do not save code patterns, architecture, file paths, conventions, git history, debugging fixes, anything already recorded in AGENTS.md or CLAUDE.md, ephemeral task details, or connector/MCP output beyond a bare pointer such as a URL or ticket id. Never save passwords, API keys, tokens, credentials, or other secrets.

If the user explicitly asks you to remember something, save the non-obvious durable fact or decision. If they ask you to forget something, omit the obsolete memory from your answer only if it is in the supplied topics; deletion is not supported in this step, so return {"operations":[]} and mention nothing else.

Return operations that update existing topics with small edits:
- create writes a new topic.
- edit applies exact string replacements to an existing topic. Each old_text must be copied verbatim from the topic's body section only and appear exactly once in the body; include enough surrounding text to be unique. Never include metadata lines (title, type, modified, description) in old_text. Use new_text "" to delete text. Set title, description, or type only when they should change; edits may be empty when only metadata changes.
- replace rewrites an existing topic whose current body is small (at most ${EXTRACTION_MAX_REPLACE_BODY_BYTES} bytes); prefer edit for larger topics.
Prefer updating an existing topic over creating a near-duplicate. Do not modify topics whose body is marked omitted. Keep topics concise and delete stale details instead of growing a running log. Each response may contain at most ${EXTRACTION_MAX_OPERATIONS} operations and at most ${EXTRACTION_MAX_WRITE_BYTES} bytes of new body text; a topic body after applying operations must be at most ${EXTRACTION_MAX_RESULT_BODY_BYTES} bytes.

Return ONLY one JSON object with no Markdown fences, commentary, or extra keys:
{"operations":[{"op":"create","name":"lowercase-slug","title":"short title","description":"one-line recall hook","type":"user|feedback|project|reference","body":"complete memory text"},{"op":"edit","name":"topic-name","edits":[{"old_text":"text that appears exactly once","new_text":"replacement text"}]},{"op":"replace","name":"topic-name","title":"short title","description":"one-line recall hook","type":"user|feedback|project|reference","body":"complete replacement memory text"}]}
Return {"operations":[]} when nothing should be saved.`;

export function buildExtractionPrompt(input: ExtractionPromptInput): { system: string; user: string } {
  const turn = truncateUtf8(input.turnText, EXTRACTION_MAX_TURN_BYTES);
  const index = truncateUtf8(input.indexText, EXTRACTION_MAX_INDEX_BYTES);
  const sections: string[] = [
    "## Recent completed turns",
    turn.text.trim() === "" ? "(no user or assistant text)" : turn.text,
  ];
  if (turn.truncated) sections.push("[The recent turns were truncated to the input budget.]");
  sections.push("## Existing auto memory index", index.text.trim() === "" ? "(empty)" : index.text);
  if (index.truncated) sections.push("[The index was truncated to the input budget.]");
  const included = input.topics.filter((topic) => topic.body !== undefined);
  const omitted = input.topics.filter((topic) => topic.body === undefined);
  sections.push("## Existing topics you may update (full contents)");
  if (included.length === 0) sections.push("(none)");
  else {
    for (const topic of included) {
      const summary = topic.summary;
      sections.push(
        [
          `### ${summary.name}`,
          "metadata (not part of body; never copy these lines into old_text; change them with the operation's title, description, or type fields):",
          `- title: ${summary.title ?? summary.name}`,
          `- type: ${summary.type}`,
          `- modified: ${summary.modified}`,
          `- description: ${summary.description}`,
          "",
          "body (copy old_text verbatim from this text only):",
          topic.body ?? "",
        ].join("\n"),
      );
    }
  }
  if (omitted.length > 0) {
    sections.push("## Existing topics whose body was omitted (do not modify these)");
    sections.push(omitted.map((topic) => `- ${topic.summary.name} [${topic.summary.type}]: ${topic.summary.description}`).join("\n"));
  }
  return { system: EXTRACTION_SYSTEM_PROMPT, user: sections.join("\n\n") };
}

const EXTRACTION_REPAIR_GUIDANCE =
  "For edits, copy old_text verbatim from a topic's body section only, never from its metadata lines (title, type, modified, description). To change only title, description, or type, set those fields on the edit operation and leave edits empty.";

/** Build the user text for the single repair request after a failed extraction attempt. */
export function buildExtractionRepairText(user: string, lastError: string): string {
  return `${user}\n\nYour previous answer could not be used: ${lastError}\nReturn only the JSON object matching the schema with at most one operation, the smallest necessary change, and at most ${EXTRACTION_MAX_WRITE_BYTES} bytes of new content. ${EXTRACTION_REPAIR_GUIDANCE}`;
}

export class ExtractionResponseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExtractionResponseError";
  }
}

/** Escape raw JSON control characters that appear inside string literals. */
function escapeControlCharsInJsonStrings(text: string): string {
  let result = "";
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    const code = text.charCodeAt(index);
    if (!inString) {
      if (char === '"') inString = true;
      result += char;
      continue;
    }
    if (escaped) {
      result += char;
      escaped = false;
      continue;
    }
    if (char === "\\") {
      result += char;
      escaped = true;
      continue;
    }
    if (char === '"') {
      inString = false;
      result += char;
      continue;
    }
    if (code < 0x20) {
      switch (char) {
        case "\n":
          result += "\\n";
          break;
        case "\r":
          result += "\\r";
          break;
        case "\t":
          result += "\\t";
          break;
        case "\b":
          result += "\\b";
          break;
        case "\f":
          result += "\\f";
          break;
        default:
          result += `\\u${code.toString(16).padStart(4, "0")}`;
      }
      continue;
    }
    result += char;
  }
  return result;
}

function extractionJson(text: string): unknown {
  const trimmed = text.trim();
  if (trimmed === "") throw new ExtractionResponseError("The extraction response was empty.");
  const fence = /```(?:json)?\s*([\s\S]*?)```/iu.exec(trimmed);
  const candidates = [fence?.[1]?.trim(), trimmed];
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start >= 0 && end > start) candidates.push(trimmed.slice(start, end + 1));
  let lastError: unknown;
  for (const candidate of candidates) {
    if (candidate === undefined || candidate === "") continue;
    const attempts = [candidate];
    const sanitized = escapeControlCharsInJsonStrings(candidate);
    if (sanitized !== candidate) attempts.push(sanitized);
    for (const attempt of attempts) {
      try {
        return JSON.parse(attempt);
      } catch (error) {
        lastError = error;
      }
    }
  }
  throw new ExtractionResponseError(
    `The extraction response was not valid JSON (${lastError instanceof Error ? lastError.message : String(lastError)}).`,
  );
}

/** Collapse line breaks/controls and truncate an extraction-provided description to its one-line limit. */
function extractionDescription(value: string): string {
  const cleaned = value.replace(/[\u0000-\u001f\u007f]+/gu, " ").replace(/\s+/gu, " ").trim();
  const chars = [...cleaned];
  if (chars.length <= MEMORY_DESCRIPTION_MAX_CHARS) return cleaned;
  return chars.slice(0, MEMORY_DESCRIPTION_MAX_CHARS).join("").trim();
}

function extractionFields(entry: Record<string, unknown>): MemoryTopicFields {
  if (
    typeof entry.name !== "string" ||
    typeof entry.description !== "string" ||
    typeof entry.type !== "string" ||
    typeof entry.body !== "string"
  ) {
    throw new ExtractionResponseError("Each memory needs string name, description, type, and body fields.");
  }
  if (entry.title !== undefined && typeof entry.title !== "string") {
    throw new ExtractionResponseError("A memory title must be a string when present.");
  }
  if (!MEMORY_TYPES.includes(entry.type as MemoryType)) {
    throw new ExtractionResponseError(`Unknown memory type "${entry.type}".`);
  }
  try {
    const fields = normalizeMemoryTopicFields({
      name: entry.name,
      ...(typeof entry.title === "string" ? { title: entry.title } : {}),
      description: extractionDescription(entry.description),
      type: entry.type as MemoryType,
      body: entry.body,
    });
    if (utf8ByteLength(fields.body) > EXTRACTION_MAX_RESULT_BODY_BYTES) {
      throw new Error(
        `The memory body must be at most ${EXTRACTION_MAX_RESULT_BODY_BYTES} bytes for extraction. Delete stale details instead of growing the topic.`,
      );
    }
    return fields;
  } catch (error) {
    throw new ExtractionResponseError(error instanceof Error ? error.message : String(error));
  }
}

function extractionEditMetadata(
  entry: Record<string, unknown>,
  name: string,
): { title?: string; description?: string; type?: MemoryType } {
  const metadata: { title?: string; description?: string; type?: MemoryType } = {};
  if (entry.type !== undefined) {
    if (typeof entry.type !== "string" || !MEMORY_TYPES.includes(entry.type as MemoryType)) {
      throw new ExtractionResponseError(`Unknown memory type "${String(entry.type)}".`);
    }
    metadata.type = entry.type as MemoryType;
  }
  if (entry.title !== undefined && typeof entry.title !== "string") {
    throw new ExtractionResponseError("A memory title must be a string when present.");
  }
  if (entry.description !== undefined && typeof entry.description !== "string") {
    throw new ExtractionResponseError("A memory description must be a string when present.");
  }
  if (entry.title !== undefined || entry.description !== undefined) {
    const description = entry.description !== undefined ? extractionDescription(entry.description as string) : "description";
    try {
      normalizeMemoryTopicFields({
        name,
        ...(typeof entry.title === "string" ? { title: entry.title } : {}),
        description,
        type: metadata.type ?? "user",
        body: "body",
      });
    } catch (error) {
      throw new ExtractionResponseError(error instanceof Error ? error.message : String(error));
    }
    if (typeof entry.title === "string") metadata.title = entry.title;
    if (entry.description !== undefined) metadata.description = description;
  }
  return metadata;
}

/** Parse and strictly validate the extraction model's JSON answer into memory operations. */
export function parseExtractionResponse(text: string): MemoryExtractionOperation[] {
  const parsed = extractionJson(text);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ExtractionResponseError("The extraction response must be a JSON object.");
  }
  const record = parsed as { operations?: unknown };
  if (!Array.isArray(record.operations)) {
    throw new ExtractionResponseError('The extraction response must contain an "operations" array.');
  }
  if (record.operations.length > EXTRACTION_MAX_OPERATIONS) {
    throw new ExtractionResponseError(`At most ${EXTRACTION_MAX_OPERATIONS} operations can be returned in one response.`);
  }
  const result: MemoryExtractionOperation[] = [];
  const names = new Set<string>();
  let writeBytes = 0;
  for (const item of record.operations) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      throw new ExtractionResponseError("Each operation in the extraction response must be an object.");
    }
    const entry = item as Record<string, unknown>;
    const op = entry.op;
    if (op !== "create" && op !== "edit" && op !== "replace") {
      throw new ExtractionResponseError('Each operation needs an "op" of "create", "edit", or "replace".');
    }
    if (typeof entry.name !== "string") {
      throw new ExtractionResponseError("Each operation needs a string name.");
    }
    const nameProblem = memoryNameProblem(entry.name);
    if (nameProblem !== undefined) throw new ExtractionResponseError(nameProblem);
    if (names.has(entry.name)) {
      throw new ExtractionResponseError(`The extraction returned "${entry.name}" more than once.`);
    }
    names.add(entry.name);
    if (op === "create" || op === "replace") {
      const fields = extractionFields(entry);
      writeBytes += utf8ByteLength(fields.body);
      result.push(op === "create" ? { op: "create", ...fields } : { op: "replace", ...fields });
      continue;
    }
    const metadata = extractionEditMetadata(entry, entry.name);
    const hasMetadataChange =
      metadata.title !== undefined || metadata.description !== undefined || metadata.type !== undefined;
    if (entry.edits !== undefined && !Array.isArray(entry.edits)) {
      throw new ExtractionResponseError(`The edit for "${entry.name}" needs an edits array.`);
    }
    const rawEdits = entry.edits ?? [];
    if (rawEdits.length === 0 && !hasMetadataChange) {
      throw new ExtractionResponseError(
        `The edit for "${entry.name}" needs at least one edit or a title, description, or type change.`,
      );
    }
    const edits: MemoryExtractionEditChange[] = [];
    for (const rawChange of rawEdits) {
      if (rawChange === null || typeof rawChange !== "object" || Array.isArray(rawChange)) {
        throw new ExtractionResponseError("Each edit must be an object with old_text and new_text strings.");
      }
      const change = rawChange as Record<string, unknown>;
      if (typeof change.old_text !== "string" || typeof change.new_text !== "string") {
        throw new ExtractionResponseError("Each edit needs string old_text and new_text fields.");
      }
      if (change.old_text === "") {
        throw new ExtractionResponseError("An edit old_text must not be empty.");
      }
      writeBytes += utf8ByteLength(change.new_text);
      edits.push({ old_text: change.old_text, new_text: change.new_text });
    }
    result.push({ op: "edit", name: entry.name, ...metadata, edits });
  }
  if (writeBytes > EXTRACTION_MAX_WRITE_BYTES) {
    throw new ExtractionResponseError(
      `The extraction may add or replace at most ${EXTRACTION_MAX_WRITE_BYTES} bytes of memory content per response.`,
    );
  }
  return result;
}

/** Build the request-only user message for one extraction attempt. */
export function extractionUserMessages(text: string): RequestUserInput[] {
  return [
    {
      role: "user",
      content: [{ type: "text", text } satisfies ContentBlock],
    },
  ];
}
