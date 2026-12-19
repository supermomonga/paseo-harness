import type { AgentMemoryStateView } from "../shared/agent-ui";
import { MEMORY_EXTRACTION_CONFLICT_MESSAGE } from "../shared/memory-rules";

export interface AutoMemoryFooterCard {
  tone: "running" | "warning" | "error";
  title: string;
  detail: string;
}

/**
 * The chat footer card for auto-save extraction, or undefined when there is nothing the user needs
 * to notice. A normal save or a quiet skip stays out of the chat; running, failed, and conflicted
 * extractions get a card that leads to the Memory panel.
 */
export function autoMemoryFooterCard(memory: AgentMemoryStateView | null | undefined): AutoMemoryFooterCard | undefined {
  const extraction = memory?.extraction;
  if (extraction === undefined) return undefined;
  if (extraction.running) {
    return {
      tone: "running",
      title: "Auto-save memories is running",
      detail: "Reading this turn for durable notes.",
    };
  }
  const last = extraction.last;
  const error =
    extraction.error ??
    (last?.outcome === "error"
      ? (last.message ?? "Auto memory extraction failed.")
      : last?.outcome === "skipped" && last.message === MEMORY_EXTRACTION_CONFLICT_MESSAGE
        ? last.message
        : undefined);
  if (error === undefined) return undefined;
  const conflict = last?.outcome === "skipped" || error === MEMORY_EXTRACTION_CONFLICT_MESSAGE;
  return {
    tone: conflict ? "warning" : "error",
    title: conflict ? "Auto-save memories skipped" : "Auto-save memories failed",
    detail: error,
  };
}
