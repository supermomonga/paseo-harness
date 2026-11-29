import { describe, expect, test } from "bun:test";
import { buildTrajectory, textOf, trajectoryDetail, type TrajectoryEvent } from "./trajectory.js";

let seq = 0;
const at = (time: number, type: string, data: unknown): TrajectoryEvent => ({ type, seq: seq++, time, data });

const events: TrajectoryEvent[] = [
  at(1000, "turn/start", { turn: 1 }),
  at(1001, "step/start", { turn: 1, step: 1 }),
  at(1002, "system/message", { turn: 1, step: 1, message: { role: "system", content: "You are a coding agent." } }),
  at(1003, "user/message", { id: "u1", role: "user", content: [{ type: "text", text: "List files" }], source: { kind: "user" } }),
  at(1004, "user/message", { id: "c1", role: "user", content: [{ type: "text", text: "Time sampled…" }], source: { kind: "time-context", form: "snapshot" } }),
  at(2000, "assistant/message", {
    turn: 1,
    step: 1,
    message: {
      content: [
        { type: "reasoning", text: "I should glob." },
        { type: "tool-call", id: "call-1", name: "glob", arguments: '{"pattern":"*"}' },
      ],
      source: { provider: "commandcode", model: "deepseek/x" },
    },
    stream: [{ type: "chunk", time: 1500, chunk: { type: "reasoning-delta", text: "I" } }],
    usage: { inputTokens: 100, outputTokens: 50, cacheReadTokens: 900 },
  }),
  at(2001, "tool/call", { turn: 1, step: 1, callId: "call-1", name: "glob", arguments: '{"pattern":"*"}' }),
  at(2101, "tool/result", { turn: 1, step: 1, message: { toolCallId: "call-1", content: [{ type: "text", text: "README.md" }] } }),
  at(2102, "step/end", { turn: 1, step: 1 }),
  at(2103, "step/start", { turn: 1, step: 2 }),
  at(2600, "assistant/message", { turn: 1, step: 2, message: { content: [{ type: "text", text: "There is a README." }] }, stream: [], usage: { inputTokens: 10, outputTokens: 5 } }),
  at(2601, "step/end", { turn: 1, step: 2 }),
  at(2602, "turn/end", { turn: 1, reason: { kind: "completed" } }),
];

describe("buildTrajectory", () => {
  const built = buildTrajectory(events);

  test("lists system, user, context, model, and tool rows in order", () => {
    expect(built.rows.map((row) => [row.kind, row.label])).toEqual([
      ["system", "System prompt"],
      ["user", "user"],
      ["context", "time-context · snapshot"],
      ["message", "commandcode/deepseek/x"],
      ["tool", "glob"],
      ["message", "assistant"],
    ]);
  });

  test("times model requests from step start and tools from call to result", () => {
    const [, , , model, tool, last] = built.rows;
    expect(model).toMatchObject({ start: 1001, durationMs: 999, ttftMs: 499, usage: { input: 1000, output: 50, cached: 900 }, turn: 1, step: 1 });
    expect(model?.preview).toBe("→ glob");
    expect(tool).toMatchObject({ durationMs: 100, status: "completed" });
    expect(tool?.preview).toBe('{"pattern":"*"} → README.md');
    expect(last).toMatchObject({ start: 2103, durationMs: 497, step: 2 });
  });

  test("sums turns, steps, tokens, and time", () => {
    expect(built.summary).toMatchObject({ turns: 1, steps: 2, inputTokens: 1010, outputTokens: 55, cachedTokens: 900, modelMs: 1496, toolMs: 100 });
  });

  test("details show the reasoning, tool call, and result", () => {
    const model = built.rows[3]!;
    const detail = trajectoryDetail(built, model.seq);
    expect(detail.sections.map((section) => section.label)).toEqual(["Reasoning", "Tool call: glob", "Usage"]);
    const tool = trajectoryDetail(built, built.rows[4]!.seq);
    expect(tool.sections).toEqual([
      { label: "Arguments", text: '{\n  "pattern": "*"\n}' },
      { label: "Result", text: "README.md" },
    ]);
    expect(() => trajectoryDetail(built, 9999)).toThrow();
  });

  test("textOf reads strings, blocks, and messages", () => {
    expect(textOf("a")).toBe("a");
    expect(textOf([{ type: "text", text: "a" }, { type: "image" }])).toBe("a\n[image]");
    expect(textOf({ content: [{ type: "text", text: "b" }] })).toBe("b");
  });
});
