/// <reference types="bun" />

import { describe, expect, test } from "bun:test";
import type { GoalStateView } from "../shared/agent-ui";
import { goalPhaseLabel, goalPillLabel } from "./goal-view";

const base: GoalStateView = {
  id: "goal-1",
  revision: 1,
  objective: "Finish the work",
  phase: "active",
  activation: "armed",
  roundsStarted: 4,
  maxGoalRounds: 256,
  createdAt: 0,
  updatedAt: 0,
};

describe("goal pill summaries", () => {
  test("shows progress only while the goal is actively running", () => {
    expect(goalPillLabel(base)).toBe("Goal 4/256");
    expect(goalPhaseLabel(base)).toBe("Working on the goal");
  });

  test.each([
    {
      state: { phase: "active", activation: "disarmed" } as const,
      phase: "Goal waiting to resume",
      pill: "Goal waiting",
    },
    { state: { phase: "paused" } as const, phase: "Goal paused", pill: "Goal paused" },
    { state: { phase: "blocked" } as const, phase: "Goal blocked", pill: "Goal blocked" },
    { state: { phase: "complete" } as const, phase: "Goal complete", pill: "Goal done" },
  ])("describes $state.phase as $pill", ({ state, phase, pill }) => {
    const goal = { ...base, ...state };
    expect(goalPillLabel(goal)).toBe(pill);
    expect(goalPhaseLabel(goal)).toBe(phase);
  });
});
