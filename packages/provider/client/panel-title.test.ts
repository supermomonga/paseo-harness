/// <reference types="bun" />

import { describe, expect, test } from "bun:test";
import { agentPanelTabTitle } from "./panel-title";

describe("agent panel tab titles", () => {
  test("names the panel and adds the agent or project name when known", () => {
    expect(agentPanelTabTitle("Goal", "Fix the failing test", "paseo-harness")).toBe("Goal · Fix the failing test");
    expect(agentPanelTabTitle("Goal", null, "paseo-harness")).toBe("Goal · paseo-harness");
    expect(agentPanelTabTitle("Goal", "  ", " ")).toBe("Goal");
    expect(agentPanelTabTitle("Memory", undefined, null)).toBe("Memory");
  });
});
