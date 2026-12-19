import { describe, expect, test } from "bun:test";
import { MEMORY_EXTRACTION_CONFLICT_MESSAGE } from "../shared/memory-rules";
import { autoMemoryFooterCard } from "./auto-memory-view";

const at = "2026-12-20T00:00:00.000Z";

describe("auto memory chat footer card", () => {
  test("stays hidden when there is nothing the user needs to notice", () => {
    expect(autoMemoryFooterCard(null)).toBeUndefined();
    expect(autoMemoryFooterCard({ projectKey: "--p-0123456789--" })).toBeUndefined();
    expect(autoMemoryFooterCard({ projectKey: "--p-0123456789--", extraction: { running: false } })).toBeUndefined();
    expect(
      autoMemoryFooterCard({
        projectKey: "--p-0123456789--",
        extraction: { running: false, last: { at, outcome: "saved", message: "Saved 1 memory.", saved: ["feedback-testing"] } },
      }),
    ).toBeUndefined();
    expect(
      autoMemoryFooterCard({
        projectKey: "--p-0123456789--",
        extraction: { running: false, last: { at, outcome: "nothing", message: "No memories were worth saving from this turn." } },
      }),
    ).toBeUndefined();
    expect(
      autoMemoryFooterCard({
        projectKey: "--p-0123456789--",
        extraction: {
          running: false,
          last: { at, outcome: "skipped", message: "The main agent already updated auto memory in this turn." },
        },
      }),
    ).toBeUndefined();
  });

  test("stays hidden while extraction is running", () => {
    expect(autoMemoryFooterCard({ projectKey: "--p-0123456789--", extraction: { running: true } })).toBeUndefined();
    expect(
      autoMemoryFooterCard({
        projectKey: "--p-0123456789--",
        extraction: {
          running: true,
          last: { at, outcome: "error", message: "The previous extraction failed." },
          error: "The previous extraction failed.",
        },
      }),
    ).toBeUndefined();
  });

  test("shows failures and conflicts with the message", () => {
    expect(
      autoMemoryFooterCard({
        projectKey: "--p-0123456789--",
        extraction: {
          running: false,
          last: { at, outcome: "error", message: "The extraction model request failed." },
          error: "The extraction model request failed.",
        },
      }),
    ).toEqual({
      tone: "error",
      title: "Auto-save memories failed",
      detail: "The extraction model request failed.",
    });
    expect(
      autoMemoryFooterCard({
        projectKey: "--p-0123456789--",
        extraction: {
          running: false,
          last: { at, outcome: "error", message: "Auto memory could not be read." },
        },
      }),
    ).toEqual({
      tone: "error",
      title: "Auto-save memories failed",
      detail: "Auto memory could not be read.",
    });
    expect(
      autoMemoryFooterCard({
        projectKey: "--p-0123456789--",
        extraction: {
          running: false,
          last: { at, outcome: "skipped", message: MEMORY_EXTRACTION_CONFLICT_MESSAGE },
          error: MEMORY_EXTRACTION_CONFLICT_MESSAGE,
        },
      }),
    ).toEqual({
      tone: "warning",
      title: "Auto-save memories skipped",
      detail: MEMORY_EXTRACTION_CONFLICT_MESSAGE,
    });
  });
});
