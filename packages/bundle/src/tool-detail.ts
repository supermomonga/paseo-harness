import type { JsonValue } from "@getpaseo/protocol/agent-types";
import type { ProviderToolCallDetail } from "@getpaseo/plugin/server/provider";

type Args = Record<string, unknown>;

const text = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
const number = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

/** Parses the arguments a model produced; malformed JSON becomes an empty object. */
export function parseArguments(raw: string | undefined): Args {
  if (raw === undefined || raw.trim() === "") return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Args) : {};
  } catch {
    return {};
  }
}

const EXIT_CODE = /\[exit code: (-?\d+)\]/u;

/** A Paseo tool card for one dsh tool call, from its name, arguments, and textual result. */
export function toolDetail(name: string, args: Args, output?: string): ProviderToolCallDetail {
  switch (name) {
    case "bash":
    case "pwsh": {
      const exit = output?.match(EXIT_CODE);
      return {
        type: "shell",
        command: text(args.command) ?? "",
        ...(text(args.workdir) ? { cwd: text(args.workdir)! } : {}),
        ...(output !== undefined ? { output } : {}),
        ...(exit ? { exitCode: Number(exit[1]) } : {}),
      };
    }
    case "read":
      return {
        type: "read",
        filePath: text(args.file_path) ?? "",
        ...(output !== undefined ? { content: output } : {}),
        ...(number(args.offset) !== undefined ? { offset: number(args.offset)! } : {}),
        ...(number(args.limit) !== undefined ? { limit: number(args.limit)! } : {}),
      };
    case "write":
      return { type: "write", filePath: text(args.file_path) ?? "", ...(text(args.content) !== undefined ? { content: text(args.content)! } : {}) };
    case "edit":
      return {
        type: "edit",
        filePath: text(args.file_path) ?? "",
        ...(text(args.old_string) !== undefined ? { oldString: text(args.old_string)! } : {}),
        ...(text(args.new_string) !== undefined ? { newString: text(args.new_string)! } : {}),
      };
    case "glob":
    case "grep":
      return {
        type: "search",
        query: text(args.pattern) ?? "",
        toolName: name,
        ...(output !== undefined ? { content: output } : {}),
      };
    case "web_search": {
      const queries = Array.isArray(args.queries) ? args.queries.filter((q): q is string => typeof q === "string") : [];
      return { type: "search", query: queries.join("; "), toolName: "web_search", ...(output !== undefined ? { content: output } : {}) };
    }
    case "web_fetch":
      return { type: "fetch", url: text(args.url) ?? "", ...(output !== undefined ? { result: output } : {}) };
    case "exit_plan_mode":
      return { type: "plan", text: text(args.plan) ?? "" };
    case "subagent":
      return {
        type: "sub_agent",
        subAgentType: "Paseo Harness",
        ...(text(args.description) ? { description: text(args.description)! } : {}),
        log: output ?? "",
      };
    default:
      return { type: "unknown", input: toJson(args), output: output ?? null };
  }
}

function toJson(value: unknown): JsonValue {
  try {
    return JSON.parse(JSON.stringify(value ?? null)) as JsonValue;
  } catch {
    return null;
  }
}

/** Readable text for a tool result's content blocks. */
export function contentText(content: ReadonlyArray<{ type: string; text?: string }> | undefined): string {
  if (content === undefined) return "";
  return content
    .map((block) => (block.type === "text" && typeof block.text === "string" ? block.text : block.type === "image" ? "[image]" : ""))
    .filter((part) => part !== "")
    .join("\n");
}
