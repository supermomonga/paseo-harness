import { describe, expect, test } from "bun:test";
import type { SessionEvent } from "@deepseek-ai/dsh-session";
import {
  buildExtractionPrompt,
  ExtractionResponseError,
  parseExtractionResponse,
  scanExtractionTurn,
} from "./memory-extract.js";
import {
  EXTRACTION_MAX_OPERATIONS,
  MEMORY_INDEX_MAX_BYTES,
  truncateMemoryIndex,
  utf8ByteLength,
} from "../../provider/shared/memory-rules.js";

const event = (type: string, data: unknown, seq: number): SessionEvent =>
  ({ type, data, seq, time: seq }) as unknown as SessionEvent;

describe("memory extraction input", () => {
  test("collects user prose, assistant prose, and tool outcomes, excluding runtime context", () => {
    const events: SessionEvent[] = [
      event("turn/start", { turn: 1 }, 0),
      event("turn/end", { turn: 1, reason: { kind: "completed" } }, 1),
      event("turn/start", { turn: 2 }, 2),
      event(
        "user/message",
        { content: [{ type: "text", text: "runtime policy" }], source: { kind: "runtime-context" } },
        3,
      ),
      event(
        "user/message",
        { content: [{ type: "text", text: "Remember that tests need a real database." }], source: { kind: "user" } },
        4,
      ),
      event(
        "assistant/message",
        {
          turn: 2,
          step: 0,
          message: {
            content: [
              { type: "reasoning", text: "hidden reasoning" },
              { type: "text", text: "I will remember that." },
            ],
          },
        },
        5,
      ),
      event("tool/call", { turn: 2, step: 0, callId: "c1", name: "memory_save", arguments: "{}" }, 6),
      event(
        "tool/result",
        { turn: 2, step: 0, message: { toolCallId: "c1", isError: false } },
        7,
      ),
      event("turn/end", { turn: 2, reason: { kind: "completed" } }, 8),
    ];
    const scan = scanExtractionTurn(events, 2);
    expect(scan.hasProse).toBe(true);
    expect(scan.mainWroteMemory).toBe(true);
    expect(scan.text).toContain("Remember that tests need a real database.");
    expect(scan.text).toContain("I will remember that.");
    expect(scan.text).not.toContain("runtime policy");
    expect(scan.text).not.toContain("hidden reasoning");
    expect(scan.text).toContain("memory_save (ok)");
  });

  test("does not treat a failed memory tool call as a memory write", () => {
    const events: SessionEvent[] = [
      event("turn/start", { turn: 1 }, 0),
      event("user/message", { content: [{ type: "text", text: "hello" }], source: { kind: "user" } }, 1),
      event("tool/call", { turn: 1, step: 0, callId: "c1", name: "memory_save", arguments: "{}" }, 2),
      event("tool/result", { turn: 1, step: 0, message: { toolCallId: "c1", isError: true } }, 3),
      event("turn/end", { turn: 1, reason: { kind: "completed" } }, 4),
    ];
    const scan = scanExtractionTurn(events, 1);
    expect(scan.mainWroteMemory).toBe(false);
    expect(scan.text).toContain("memory_save (failed)");
  });

  test("reports no prose for an empty turn", () => {
    const events: SessionEvent[] = [
      event("turn/start", { turn: 1 }, 0),
      event("turn/end", { turn: 1, reason: { kind: "completed" } }, 1),
    ];
    expect(scanExtractionTurn(events, 1)).toEqual({ text: "", mainWroteMemory: false, hasProse: false });
  });
});

describe("memory extraction output", () => {
  const valid = {
    name: "feedback-testing",
    title: "Use a real database",
    description: "Integration tests need the real database",
    type: "feedback" as const,
    body: "Use the real database." + "\n\n**Why:** a mock missed a migration bug.",
  };

  test("parses plain and fenced JSON and ignores surrounding prose", () => {
    const parsed = parseExtractionResponse(JSON.stringify({ memories: [valid] }));
    expect(parsed).toEqual([valid]);
    const fenced = parseExtractionResponse("Here is the result:\n```json\n" + JSON.stringify({ memories: [valid] }) + "\n```");
    expect(fenced).toEqual([valid]);
    expect(parseExtractionResponse('{"memories":[]}')).toEqual([]);
    expect(() => parseExtractionResponse("not json")).toThrow(ExtractionResponseError);
    expect(() => parseExtractionResponse('{"other":[]}')).toThrow(/memories/u);
    expect(() => parseExtractionResponse(JSON.stringify({ memories: [valid], extra: true }))).not.toThrow();
    const tooMany = Array.from({ length: EXTRACTION_MAX_OPERATIONS + 1 }, (_, index) => ({
      ...valid,
      name: `topic-${index}`,
    }));
    expect(() => parseExtractionResponse(JSON.stringify({ memories: tooMany }))).toThrow(ExtractionResponseError);
    expect(() =>
      parseExtractionResponse(
        JSON.stringify({ memories: [{ ...valid, body: "secret: sk-proj-abcdefghijklmnopqrstuvwx" }] }),
      ),
    ).toThrow(/secret/u);
  });

  test("builds a bounded prompt that marks omitted topic bodies", () => {
    const prompt = buildExtractionPrompt({
      turnText: "User: please remember the database rule",
      indexText: "- [Use a real database](feedback-testing.md) — Integration tests need the real database",
      topics: [
        {
          summary: {
            name: "feedback-testing",
            title: "Use a real database",
            description: "Integration tests need the real database",
            type: "feedback",
            modified: "2026-12-17T00:00:00.000Z",
            version: "v1",
            bytes: 100,
          },
          body: "Use the real database.",
        },
        {
          summary: {
            name: "omitted-topic",
            description: "A topic without its body",
            type: "project",
            modified: "2026-12-16T00:00:00.000Z",
            version: "v2",
            bytes: 100,
          },
        },
      ],
    });
    expect(prompt.system).toContain('"memories"');
    expect(prompt.user).toContain("Recent completed turn");
    expect(prompt.user).toContain("please remember the database rule");
    expect(prompt.user).toContain("### feedback-testing");
    expect(prompt.user).toContain("Use the real database.");
    expect(prompt.user).toContain("Existing topics whose body was omitted");
    expect(prompt.user).toContain("omitted-topic");
    const huge = buildExtractionPrompt({
      turnText: "x".repeat(50_000),
      indexText: "- ".repeat(MEMORY_INDEX_MAX_BYTES),
      topics: [],
    });
    expect(huge.user.length).toBeLessThan(60_000);
    expect(huge.user).toContain("truncated");
    const trunc = truncateMemoryIndex("- line");
    expect(trunc.truncated).toBe(false);
    expect(utf8ByteLength("abc")).toBe(3);
  });
});
