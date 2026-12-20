import { describe, expect, test } from "bun:test";
import type { SessionEvent } from "@deepseek-ai/dsh-session";
import {
  buildExtractionPrompt,
  buildExtractionRepairText,
  ExtractionResponseError,
  latestCompletedTurn,
  parseExtractionResponse,
  scanExtractionRange,
} from "./memory-extract.js";
import {
  EXTRACTION_MAX_OPERATIONS,
  EXTRACTION_MAX_RESULT_BODY_BYTES,
  EXTRACTION_MAX_WRITE_BYTES,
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
    const scan = scanExtractionRange(events, 1, 2);
    expect(scan.hasProse).toBe(true);
    expect(scan.mainWroteMemory).toBe(true);
    expect(scan.text).toContain("Remember that tests need a real database.");
    expect(scan.text).toContain("I will remember that.");
    expect(scan.text).not.toContain("runtime policy");
    expect(scan.text).not.toContain("hidden reasoning");
    expect(scan.text).toContain("memory_save (ok)");
  });

  test("scans a range after the cursor and keeps only completed turns through the target", () => {
    const events: SessionEvent[] = [
      event("turn/start", { turn: 1 }, 0),
      event("user/message", { content: [{ type: "text", text: "old turn text" }], source: { kind: "user" } }, 1),
      event("assistant/message", { turn: 1, step: 0, message: { content: [{ type: "text", text: "old answer" }] } }, 2),
      event("turn/end", { turn: 1, reason: { kind: "completed" } }, 3),
      event("turn/start", { turn: 2 }, 4),
      event("user/message", { content: [{ type: "text", text: "first new question" }], source: { kind: "user" } }, 5),
      event("assistant/message", { turn: 2, step: 0, message: { content: [{ type: "text", text: "first new answer" }] } }, 6),
      event("turn/end", { turn: 2, reason: { kind: "completed" } }, 7),
      event("turn/start", { turn: 3 }, 8),
      event("user/message", { content: [{ type: "text", text: "second new question" }], source: { kind: "user" } }, 9),
      event("assistant/message", { turn: 3, step: 0, message: { content: [{ type: "text", text: "second new answer" }] } }, 10),
      event("turn/end", { turn: 3, reason: { kind: "completed" } }, 11),
      event("turn/start", { turn: 4 }, 12),
      event("assistant/message", { turn: 4, step: 0, message: { content: [{ type: "text", text: "future answer" }] } }, 13),
      event("turn/end", { turn: 4, reason: { kind: "completed" } }, 14),
    ];
    const scan = scanExtractionRange(events, 1, 3);
    expect(scan.hasProse).toBe(true);
    expect(scan.text).toContain("first new question");
    expect(scan.text).toContain("second new answer");
    expect(scan.text).not.toContain("old turn text");
    expect(scan.text).not.toContain("future answer");
    expect(latestCompletedTurn(events)).toBe(4);
    expect(scanExtractionRange(events, 3, 3)).toEqual({ text: "", mainWroteMemory: false, hasProse: false });
  });

  test("drops older content and keeps the newest turns when the range exceeds the input budget", () => {
    const events: SessionEvent[] = [
      event("turn/start", { turn: 1 }, 0),
      event("assistant/message", { turn: 1, step: 0, message: { content: [{ type: "text", text: "OLD ".repeat(10_000) }] } }, 1),
      event("turn/end", { turn: 1, reason: { kind: "completed" } }, 2),
      event("turn/start", { turn: 2 }, 3),
      event("assistant/message", { turn: 2, step: 0, message: { content: [{ type: "text", text: "NEWEST-ANSWER" }] } }, 4),
      event("turn/end", { turn: 2, reason: { kind: "completed" } }, 5),
    ];
    const scan = scanExtractionRange(events, 0, 2);
    expect(scan.hasProse).toBe(true);
    expect(utf8ByteLength(scan.text)).toBeLessThanOrEqual(16_100);
    expect(scan.text).toContain("NEWEST-ANSWER");
    expect(scan.text).not.toContain("OLD OLD");
    expect(scan.text).toContain("Earlier content was truncated");
  });

  test("does not treat a failed memory tool call as a memory write", () => {
    const events: SessionEvent[] = [
      event("turn/start", { turn: 1 }, 0),
      event("user/message", { content: [{ type: "text", text: "hello" }], source: { kind: "user" } }, 1),
      event("tool/call", { turn: 1, step: 0, callId: "c1", name: "memory_save", arguments: "{}" }, 2),
      event("tool/result", { turn: 1, step: 0, message: { toolCallId: "c1", isError: true } }, 3),
      event("turn/end", { turn: 1, reason: { kind: "completed" } }, 4),
    ];
    const scan = scanExtractionRange(events, 0, 1);
    expect(scan.mainWroteMemory).toBe(false);
    expect(scan.text).toContain("memory_save (failed)");
  });

  test("reports no prose for an empty turn", () => {
    const events: SessionEvent[] = [
      event("turn/start", { turn: 1 }, 0),
      event("turn/end", { turn: 1, reason: { kind: "completed" } }, 1),
    ];
    expect(scanExtractionRange(events, 0, 1)).toEqual({ text: "", mainWroteMemory: false, hasProse: false });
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

  test("parses create, edit, replace, fenced JSON, and empty operations", () => {
    const parsed = parseExtractionResponse(JSON.stringify({ operations: [{ op: "create", ...valid }] }));
    expect(parsed).toEqual([{ op: "create", ...valid }]);
    const fenced = parseExtractionResponse(
      "Here is the result:\n```json\n" + JSON.stringify({ operations: [{ op: "replace", ...valid }] }) + "\n```",
    );
    expect(fenced).toEqual([{ op: "replace", ...valid }]);
    expect(parseExtractionResponse('{"operations":[]}')).toEqual([]);
    const edited = parseExtractionResponse(
      JSON.stringify({
        operations: [
          {
            op: "edit",
            name: "feedback-testing",
            edits: [{ old_text: "mock", new_text: "database" }],
            description: "updated hook",
          },
        ],
      }),
    );
    expect(edited).toEqual([
      {
        op: "edit",
        name: "feedback-testing",
        description: "updated hook",
        edits: [{ old_text: "mock", new_text: "database" }],
      },
    ]);
    expect(() => parseExtractionResponse("not json")).toThrow(ExtractionResponseError);
    expect(() => parseExtractionResponse('{"other":[]}')).toThrow(/operations/u);
    expect(() => parseExtractionResponse(JSON.stringify({ operations: [{ op: "create", ...valid }], extra: true }))).not.toThrow();
    const tooMany = Array.from({ length: EXTRACTION_MAX_OPERATIONS + 1 }, (_, index) => ({
      op: "create",
      ...valid,
      name: `topic-${index}`,
    }));
    expect(() => parseExtractionResponse(JSON.stringify({ operations: tooMany }))).toThrow(ExtractionResponseError);
    expect(() =>
      parseExtractionResponse(
        JSON.stringify({ operations: [{ op: "create", ...valid, body: "secret: sk-proj-abcdefghijklmnopqrstuvwx" }] }),
      ),
    ).toThrow(/secret/u);
    expect(() =>
      parseExtractionResponse(
        JSON.stringify({
          operations: [
            { op: "create", ...valid },
            { op: "create", ...valid, name: "feedback-testing" },
          ],
        }),
      ),
    ).toThrow(/more than once/u);
    expect(() =>
      parseExtractionResponse(
        JSON.stringify({ operations: [{ op: "edit", name: "feedback-testing", edits: [] }] }),
      ),
    ).toThrow(/at least one edit or a title, description, or type change/u);
    expect(
      parseExtractionResponse(
        JSON.stringify({
          operations: [
            { op: "edit", name: "feedback-testing", description: "updated hook", edits: [] },
            { op: "edit", name: "feedback-other", title: "Updated title" },
          ],
        }),
      ),
    ).toEqual([
      { op: "edit", name: "feedback-testing", description: "updated hook", edits: [] },
      { op: "edit", name: "feedback-other", title: "Updated title", edits: [] },
    ]);
    expect(() =>
      parseExtractionResponse(
        JSON.stringify({
          operations: [{ op: "edit", name: "feedback-testing", edits: [{ old_text: "", new_text: "x" }] }],
        }),
      ),
    ).toThrow(/old_text must not be empty/u);
  });

  test("repairs raw control characters in JSON strings and truncates long descriptions", () => {
    const withControlChars = `{"operations":[{"op":"create","name":"feedback-testing","description":"line one\nline two","type":"feedback","body":"first line\nsecond\tline"}]}`;
    const parsed = parseExtractionResponse(withControlChars);
    expect(parsed).toHaveLength(1);
    const create = parsed[0]!;
    expect(create.op).toBe("create");
    if (create.op === "create") {
      expect(create.description).toBe("line one line two");
      expect(create.body).toBe("first line\nsecond\tline");
    }
    const longDescription = "x".repeat(300) + "\nsecond";
    const truncated = parseExtractionResponse(
      JSON.stringify({ operations: [{ op: "create", ...valid, description: longDescription }] }),
    );
    expect(truncated[0]!.op).toBe("create");
    if (truncated[0]!.op === "create") {
      expect([...truncated[0]!.description]).toHaveLength(240);
      expect(truncated[0]!.description).not.toContain("\n");
    }
    const edit = parseExtractionResponse(
      JSON.stringify({
        operations: [
          {
            op: "edit",
            name: "feedback-testing",
            description: longDescription,
            edits: [{ old_text: "mock", new_text: "database" }],
          },
        ],
      }),
    )[0]!;
    if (edit.op === "edit") {
      expect([...(edit.description ?? "")]).toHaveLength(240);
    }
  });

  test("enforces extraction-only body and write limits", () => {
    expect(() =>
      parseExtractionResponse(
        JSON.stringify({
          operations: [{ op: "create", ...valid, body: "x".repeat(EXTRACTION_MAX_RESULT_BODY_BYTES + 1) }],
        }),
      ),
    ).toThrow(/at most 8000 bytes for extraction/u);
    expect(() =>
      parseExtractionResponse(
        JSON.stringify({
          operations: [
            {
              op: "edit",
              name: "feedback-testing",
              edits: [{ old_text: "old", new_text: "x".repeat(EXTRACTION_MAX_WRITE_BYTES + 1) }],
            },
          ],
        }),
      ),
    ).toThrow(/at most 6000 bytes/u);
    expect(() =>
      parseExtractionResponse(
        JSON.stringify({
          operations: [
            {
              op: "edit",
              name: "feedback-testing",
              edits: [{ old_text: "old", new_text: "x".repeat(EXTRACTION_MAX_WRITE_BYTES) }],
            },
          ],
        }),
      ),
    ).not.toThrow();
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
    expect(prompt.system).toContain('"operations"');
    expect(prompt.system).toContain("per-run status log");
    expect(prompt.system).toContain("old_text");
    expect(prompt.system).toContain("Never include metadata lines");
    expect(prompt.system).toContain("edits may be empty");
    expect(prompt.user).toContain("Recent completed turns");
    expect(prompt.user).toContain("please remember the database rule");
    expect(prompt.user).toContain("### feedback-testing");
    expect(prompt.user).toContain("metadata (not part of body");
    expect(prompt.user).toContain("body (copy old_text verbatim from this text only)");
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

  test("adds targeted edit guidance to the repair request", () => {
    const repair = buildExtractionRepairText("original prompt", "The edit used metadata");
    expect(repair).toContain("original prompt");
    expect(repair).toContain("previous answer could not be used: The edit used metadata");
    expect(repair).toContain("copy old_text verbatim from a topic's body section only");
    expect(repair).toContain("leave edits empty");
  });
});
