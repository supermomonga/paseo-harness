import type { ProviderTimelineItem } from "@getpaseo/plugin/server/provider";

import type { JsonValue } from "@getpaseo/protocol/agent-types";

export interface ToolJobsNoticeInput {
  seq: number;
  messageId: string;
  summary: string;
  text: string;
}

const STATUS_END = /\[status: ([a-z]+)(?:, (.*))?\]\s*$/u;
const STATUS_AFTER_FINISHED = /finished \[status: ([a-z]+)(?:, ([^\]]*))?\](?:[.\s]|$)/u;
const STATUS_ANY = /\[status: ([a-z]+)(?:, ([^\]]*))?\]/u;
const JOB_PREFIX = /^background job ([A-Za-z0-9._:-]+)(?: \(([^:)]+):)?/u;
const EXIT_CODE = /exit code: (-?\d+)/u;

function readJobStatus(summary: string, text: string): { status: string; detail?: string } {
  for (const match of [STATUS_END.exec(summary), STATUS_AFTER_FINISHED.exec(text), STATUS_ANY.exec(summary), STATUS_ANY.exec(text)]) {
    if (!match) continue;
    const detail = match[2]?.trim();
    return { status: match[1]!.toLowerCase(), ...(detail ? { detail } : {}) };
  }
  return { status: "completed" };
}

/** A dsh `tool-jobs` completion notice as the synthetic tool call Paseo's Claude provider uses. */
export function toolJobsNoticeItem(input: ToolJobsNoticeInput): ProviderTimelineItem {
  const summary = input.summary.trim();
  const text = input.text.trim();
  const { status: jobStatus, detail: statusDetail } = readJobStatus(summary, text);
  const status = jobStatus === "failed" ? "failed" : jobStatus === "killed" ? "canceled" : "completed";
  const label = status === "failed" ? "Failed" : status === "canceled" ? "Stopped" : "Completed";
  const job = JOB_PREFIX.exec(text);
  const jobId = job?.[1];
  const jobKind = job?.[2]?.trim();
  const exitCode = statusDetail === undefined ? undefined : EXIT_CODE.exec(statusDetail)?.[1];
  const metadata: Record<string, JsonValue> = {
    synthetic: true,
    source: "dsh_tool_jobs",
    status: jobStatus,
    ...(jobId ? { jobId } : {}),
    ...(jobKind ? { kind: jobKind } : {}),
    ...(exitCode !== undefined ? { exitCode: Number(exitCode) } : {}),
  };
  const body = text || summary;
  const base = {
    id: `notice:${input.seq}`,
    type: "tool_call" as const,
    callId: `tool-jobs:${input.messageId}`,
    name: "background_job",
    detail: {
      type: "plain_text" as const,
      label,
      icon: "square_terminal" as const,
      ...(body ? { text: body } : {}),
    },
    metadata,
  };
  if (status === "failed") {
    return { ...base, status: "failed", error: statusDetail ?? "The background job failed." };
  }
  return { ...base, status: status === "canceled" ? "canceled" : "completed", error: null };
}
