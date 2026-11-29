/**
 * The last event to keep when rewinding to before a user message. A message that started its turn
 * goes with the whole turn; a message steered into a running turn, or queued behind another one,
 * keeps what came before it.
 */
export function rewindBoundary(events: readonly { type: string; seq: number; data: unknown }[], messageId: string): number {
  const index = events.findIndex((event) => event.type === "user/message" && (event.data as { id?: unknown })?.id === messageId);
  if (index < 0) throw new Error("The message is not in this session");
  const before = events[index]!.seq - 1;
  for (let i = index - 1; i >= 0; i--) {
    const event = events[i]!;
    if (event.type === "turn/start") return event.seq - 1;
    if (event.type === "assistant/message") return before;
    if (event.type === "user/message" && (event.data as { source?: { kind?: string } })?.source?.kind === "user") return before;
  }
  return before;
}
