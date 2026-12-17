import type { ContentBlock, RequestUserInput } from "@deepseek-ai/dsh-llm";
import type { SessionEvent } from "@deepseek-ai/dsh-session";
import {
  EXTRACTION_MAX_INDEX_BYTES,
  EXTRACTION_MAX_OPERATIONS,
  EXTRACTION_MAX_TURN_BYTES,
  MEMORY_TYPES,
  normalizeMemoryTopicFields,
  truncateUtf8,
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
  readonly attempt: number;
  readonly provider: string;
  readonly model: string;
  readonly system: string;
  readonly messages: ReadonlyArray<{ readonly role: "user"; readonly content: ReadonlyArray<{ readonly type: "text"; readonly text: string }> }>;
  readonly maxTokens: number;
  readonly inputBytes: number;
}

export interface MemoryExtractionResultRecord {
  readonly turn: number;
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

/**
 * Collect the user prose, assistant prose, and tool names/outcomes of one completed turn.
 * Runtime context, notices, tool arguments, and tool results are deliberately excluded.
 */
export function scanExtractionTurn(events: readonly SessionEvent[], turn: number): ExtractionTurn {
  let startIndex = -1;
  let endIndex = -1;
  for (let index = 0; index < events.length; index++) {
    const event = events[index]!;
    if (event.type === "turn/start" && (event.data as { turn?: number }).turn === turn) {
      startIndex = index;
      break;
    }
  }
  if (startIndex < 0) return { text: "", mainWroteMemory: false, hasProse: false };
  for (let index = startIndex; index < events.length; index++) {
    const event = events[index]!;
    if (event.type === "turn/end" && (event.data as { turn?: number }).turn === turn) {
      endIndex = index;
      break;
    }
  }
  if (endIndex < 0) return { text: "", mainWroteMemory: false, hasProse: false };
  let boundary = 0;
  for (let index = startIndex - 1; index >= 0; index--) {
    if (events[index]!.type === "turn/end") {
      boundary = index + 1;
      break;
    }
  }
  const lines: string[] = [];
  let hasProse = false;
  let mainWroteMemory = false;
  const calls = new Map<string, { name: string; failed?: boolean }>();
  const callOrder: string[] = [];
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
        if (data.turn !== turn) break;
        const text = contentText((data.message as { content?: unknown } | undefined)?.content).trim();
        if (text === "") break;
        hasProse = true;
        lines.push(`Assistant:\n${text}`);
        break;
      }
      case "tool/call": {
        if (data.turn !== turn) break;
        const callId = String(data.callId);
        const name = String(data.name);
        calls.set(callId, { name });
        callOrder.push(callId);
        break;
      }
      case "tool/result": {
        if (data.turn !== turn) break;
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
  const truncated = truncateUtf8(lines.join("\n\n"), EXTRACTION_MAX_TURN_BYTES);
  return {
    text: truncated.truncated ? `${truncated.text}\n\n[The turn was truncated.]` : truncated.text,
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

const EXTRACTION_SYSTEM_PROMPT = `You maintain a coding agent's auto memory for one repository. Analyze the supplied completed conversation turn and decide what, if anything, should be saved as durable memories for future conversations. Do not call tools and do not investigate the codebase; use only the supplied turn and existing memory.

Auto memory types:
- user: the user's role, expertise, responsibilities, and working preferences.
- feedback: corrections the user gave or non-obvious approaches they confirmed; include a **Why:** line and a **How to apply:** line in the body.
- project: ongoing work, goals, decisions, deadlines, or constraints that are not derivable from code or git history; convert relative dates to absolute dates.
- reference: where to find information outside the project, such as an issue tracker, dashboard, or documentation URL.

Save only facts that will help a future conversation. Most turns save nothing. Do not save code patterns, architecture, file paths, conventions, git history, debugging fixes, anything already recorded in AGENTS.md or CLAUDE.md, ephemeral task details, or connector/MCP output beyond a bare pointer such as a URL or ticket id. Never save passwords, API keys, tokens, credentials, or other secrets.

If the user explicitly asks you to remember something, save the non-obvious durable fact or decision. If they ask you to forget something, omit the obsolete memory from your answer only if it is in the supplied topics; deletion is not supported in this step, so return memories: [] and mention nothing else.

When updating an existing topic, reuse its exact name and return its complete updated title, description, type, and body; the new file replaces the old one. Prefer updating an existing topic over creating a near-duplicate. Do not edit topics whose body is marked omitted.

Return ONLY one JSON object with no Markdown fences, commentary, or extra keys:
{"memories":[{"name":"lowercase-slug","title":"short title","description":"one-line recall hook","type":"user|feedback|project|reference","body":"complete memory text"}]}
Return {"memories":[]} when nothing should be saved.`;

export function buildExtractionPrompt(input: ExtractionPromptInput): { system: string; user: string } {
  const turn = truncateUtf8(input.turnText, EXTRACTION_MAX_TURN_BYTES);
  const index = truncateUtf8(input.indexText, EXTRACTION_MAX_INDEX_BYTES);
  const sections: string[] = [
    "## Recent completed turn",
    turn.text.trim() === "" ? "(no user or assistant text)" : turn.text,
  ];
  if (turn.truncated) sections.push("[The recent turn was truncated to the input budget.]");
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
          `title: ${summary.title ?? summary.name}`,
          `type: ${summary.type}`,
          `modified: ${summary.modified}`,
          `description: ${summary.description}`,
          "",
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

export class ExtractionResponseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExtractionResponseError";
  }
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
    try {
      return JSON.parse(candidate);
    } catch (error) {
      lastError = error;
    }
  }
  throw new ExtractionResponseError(
    `The extraction response was not valid JSON (${lastError instanceof Error ? lastError.message : String(lastError)}).`,
  );
}

/** Parse and strictly validate the extraction model's JSON answer into normalized topic fields. */
export function parseExtractionResponse(text: string): MemoryTopicFields[] {
  const parsed = extractionJson(text);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ExtractionResponseError("The extraction response must be a JSON object.");
  }
  const record = parsed as { memories?: unknown };
  if (!Array.isArray(record.memories)) {
    throw new ExtractionResponseError('The extraction response must contain a "memories" array.');
  }
  if (record.memories.length > EXTRACTION_MAX_OPERATIONS) {
    throw new ExtractionResponseError(`At most ${EXTRACTION_MAX_OPERATIONS} memories can be returned in one response.`);
  }
  const result: MemoryTopicFields[] = [];
  for (const item of record.memories) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      throw new ExtractionResponseError("Each memory in the extraction response must be an object.");
    }
    const entry = item as Record<string, unknown>;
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
      result.push(
        normalizeMemoryTopicFields({
          name: entry.name,
          ...(typeof entry.title === "string" ? { title: entry.title } : {}),
          description: entry.description,
          type: entry.type as MemoryType,
          body: entry.body,
        }),
      );
    } catch (error) {
      throw new ExtractionResponseError(error instanceof Error ? error.message : String(error));
    }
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

