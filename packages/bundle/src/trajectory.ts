import type { TrajectoryDetail, TrajectoryRow, TrajectorySummary } from "@supermomonga/paseo-harness-protocol";

/** The parts of a dsh session event the trajectory reads. */
export interface TrajectoryEvent {
  readonly type: string;
  readonly seq: number;
  readonly time: number;
  readonly data: unknown;
}

type Data = Record<string, any>;

const PREVIEW_CHARS = 240;
const RAW_CHARS = 200_000;

/** Readable text from a dsh message or content list. */
export function textOf(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value))
    return value
      .map((block) => {
        if (typeof block === "string") return block;
        if (block && typeof block === "object") {
          const b = block as Data;
          if (typeof b.text === "string") return b.text;
          if (b.type === "image") return "[image]";
          if (b.type === "file") return "[file]";
          if (b.type === "tool-call") return `[tool call ${b.name ?? ""}]`;
        }
        return "";
      })
      .filter((part) => part !== "")
      .join("\n");
  if (value && typeof value === "object") {
    const v = value as Data;
    if ("content" in v) return textOf(v.content);
    if (typeof v.text === "string") return v.text;
  }
  return "";
}

function contentBlocks(message: unknown, type: string): string {
  const content = (message as Data | undefined)?.content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block: Data) => block?.type === type && typeof block.text === "string")
    .map((block: Data) => block.text as string)
    .join("\n");
}

const preview = (text: string) => {
  const line = text.replace(/\s+/gu, " ").trim();
  return line.length > PREVIEW_CHARS ? `${line.slice(0, PREVIEW_CHARS - 1)}…` : line;
};

/** The first token's time in an assistant stream record list, when dsh recorded one. */
function firstTokenTime(stream: unknown): number | undefined {
  if (!Array.isArray(stream)) return undefined;
  let first: number | undefined;
  for (const record of stream as Data[]) {
    if (record?.type === "chunk" && typeof record.time === "number") {
      const chunk = record.chunk as Data | undefined;
      if ((chunk?.type === "text-delta" || chunk?.type === "reasoning-delta") && chunk.text) first = Math.min(first ?? Infinity, record.time);
    } else if (typeof record?.time0 === "number" && (record.type === "text-chunks" || record.type === "reasoning-chunks")) {
      first = Math.min(first ?? Infinity, record.time0);
    }
  }
  return first;
}

interface Built {
  rows: TrajectoryRow[];
  summary: TrajectorySummary;
  /** The events behind each row, by the row's seq. */
  sources: Map<number, TrajectoryEvent[]>;
}

/** Builds the trajectory rows and totals from a session's events, in log order. */
export function buildTrajectory(events: readonly TrajectoryEvent[]): Built {
  const rows: TrajectoryRow[] = [];
  const sources = new Map<number, TrajectoryEvent[]>();
  const summary: TrajectorySummary = { turns: 0, steps: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0, modelMs: 0, toolMs: 0 };
  let decodeMs = 0;
  let turn: number | undefined;
  let step: number | undefined;
  let stepStart: number | undefined;
  const tools = new Map<string, TrajectoryRow>();
  const compactions = new Map<string, TrajectoryRow>();
  const add = (row: TrajectoryRow, events: TrajectoryEvent[]) => {
    rows.push(row);
    sources.set(row.seq, events);
    return row;
  };
  const at = () => ({ ...(turn !== undefined ? { turn } : {}), ...(step !== undefined ? { step } : {}) });

  for (const event of events) {
    const data = (event.data ?? {}) as Data;
    switch (event.type) {
      case "turn/start":
        turn = data.turn;
        step = undefined;
        summary.turns++;
        break;
      case "step/start":
        step = data.step;
        stepStart = event.time;
        summary.steps++;
        break;
      case "system/message": {
        const text = textOf(data.message);
        add({ seq: event.seq, kind: "system", ...at(), label: "System prompt", preview: preview(text), start: event.time, status: "completed" }, [event]);
        break;
      }
      case "request/header":
        if (data.reason === "change")
          add(
            { seq: event.seq, kind: "system", ...at(), label: "Request settings changed", preview: preview(`${data.header?.tools?.length ?? 0} tools`), start: event.time, status: "completed" },
            [event],
          );
        break;
      case "developer/message":
        add({ seq: event.seq, kind: "context", ...at(), label: "developer", preview: preview(textOf(data.message)), start: event.time, status: "completed" }, [event]);
        break;
      case "user/message": {
        const source = (data.source ?? {}) as Data;
        const kind = source.kind === "user" ? "user" : "context";
        const label = kind === "user" ? "user" : [source.kind, source.form].filter(Boolean).join(" · ") || "context";
        add({ seq: event.seq, kind, ...at(), label, preview: preview(textOf(data.content)), start: event.time, status: "completed" }, [event]);
        break;
      }
      case "assistant/message": {
        const message = data.message as Data | undefined;
        const text = contentBlocks(message, "text");
        const reasoning = contentBlocks(message, "reasoning");
        const calls = Array.isArray(message?.content) ? (message!.content as Data[]).filter((b) => b?.type === "tool-call").map((b) => b.name) : [];
        const start = stepStart ?? event.time;
        const duration = Math.max(0, event.time - start);
        const usage = data.usage as Data | undefined;
        const input = (usage?.inputTokens ?? 0) + (usage?.cacheReadTokens ?? 0) + (usage?.cacheWriteTokens ?? 0);
        const cached = usage?.cacheReadTokens ?? 0;
        const output = usage?.outputTokens ?? 0;
        const first = firstTokenTime(data.stream);
        summary.inputTokens += input;
        summary.cachedTokens += cached;
        summary.outputTokens += output;
        summary.modelMs += duration;
        if (first !== undefined && output > 0) decodeMs += Math.max(0, event.time - first);
        const model = [message?.source?.provider, message?.source?.model].filter(Boolean).join("/");
        add(
          {
            seq: event.seq,
            kind: "message",
            ...at(),
            label: model || "assistant",
            preview: preview(text || (calls.length > 0 ? `→ ${calls.join(", ")}` : reasoning)),
            start,
            durationMs: duration,
            status: data.interrupted ? "interrupted" : "completed",
            ...(usage ? { usage: { input, output, cached } } : {}),
            ...(first !== undefined ? { ttftMs: Math.max(0, first - start) } : {}),
          },
          [event],
        );
        break;
      }
      case "tool/call": {
        const row = add(
          { seq: event.seq, kind: "tool", ...at(), label: String(data.name), preview: preview(String(data.arguments ?? "")), start: event.time, status: "running" },
          [event],
        );
        tools.set(String(data.callId), row);
        break;
      }
      case "tool/result": {
        const message = data.message as Data | undefined;
        const row = tools.get(String(message?.toolCallId));
        if (row === undefined) break;
        row.durationMs = Math.max(0, event.time - row.start);
        row.status = message?.isError ? "failed" : "completed";
        row.preview = preview(`${row.preview} → ${textOf(message?.content)}`);
        summary.toolMs += row.durationMs;
        sources.get(row.seq)?.push(event);
        break;
      }
      case "compaction/start": {
        const row = add({ seq: event.seq, kind: "compacted", ...at(), label: "Compaction", preview: "Compacting the conversation", start: event.time, status: "running" }, [event]);
        compactions.set(String(data.compactionId), row);
        break;
      }
      case "compaction/end": {
        const row = compactions.get(String(data.compactionId));
        if (row === undefined) break;
        row.durationMs = Math.max(0, event.time - row.start);
        row.status = data.error ? "failed" : "completed";
        if (data.error) row.preview = preview(String(data.error));
        sources.get(row.seq)?.push(event);
        break;
      }
      case "compaction/summary":
        for (const row of compactions.values()) if (row.status === "running") sources.get(row.seq)?.push(event);
        break;
      default:
        break;
    }
  }
  if (decodeMs > 0) summary.tokensPerSecond = Math.round((summary.outputTokens / decodeMs) * 1000);
  return { rows, summary, sources };
}

const pretty = (raw: unknown): string => {
  if (typeof raw !== "string") return JSON.stringify(raw, null, 2) ?? "";
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
};

/** The readable sections and raw events behind one trajectory row. */
export function trajectoryDetail(built: Built, seq: number): TrajectoryDetail {
  const row = built.rows.find((candidate) => candidate.seq === seq);
  const events = built.sources.get(seq);
  if (row === undefined || events === undefined) throw new Error(`No trajectory row ${seq}`);
  const sections: TrajectoryDetail["sections"] = [];
  for (const event of events) {
    const data = (event.data ?? {}) as Data;
    switch (event.type) {
      case "assistant/message": {
        const reasoning = contentBlocks(data.message, "reasoning");
        const text = contentBlocks(data.message, "text");
        if (reasoning) sections.push({ label: "Reasoning", text: reasoning });
        if (text) sections.push({ label: "Response", text });
        const calls = Array.isArray(data.message?.content) ? (data.message.content as Data[]).filter((b) => b?.type === "tool-call") : [];
        for (const call of calls) sections.push({ label: `Tool call: ${call.name}`, text: pretty(call.arguments) });
        if (data.usage) sections.push({ label: "Usage", text: JSON.stringify(data.usage, null, 2) });
        break;
      }
      case "tool/call":
        sections.push({ label: "Arguments", text: pretty(data.arguments) });
        break;
      case "tool/result":
        sections.push({ label: data.message?.isError ? "Error" : "Result", text: textOf(data.message?.content) });
        if (data.error) sections.push({ label: "Error detail", text: JSON.stringify(data.error, null, 2) });
        break;
      case "compaction/summary":
        sections.push({ label: "Summary", text: textOf(data) || JSON.stringify(data, null, 2) });
        break;
      case "request/header":
        sections.push({ label: "Tools", text: ((data.header?.tools ?? []) as Data[]).map((tool) => tool.name).join("\n") });
        break;
      default:
        if (event.type === "system/message" || event.type === "developer/message") sections.push({ label: "Content", text: textOf(data.message) });
        else if (event.type === "user/message") sections.push({ label: "Content", text: textOf(data.content) });
    }
  }
  const raw = JSON.stringify(events, null, 2);
  return {
    seq,
    title: `${row.kind} · ${row.label}`,
    sections,
    raw: raw.length > RAW_CHARS ? `${raw.slice(0, RAW_CHARS)}\n… (truncated)` : raw,
  };
}
