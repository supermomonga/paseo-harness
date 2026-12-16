import { describe, expect, test } from "bun:test";
import { createSakuraUsageSource, sakuraUsageReport } from "./usage.js";

describe("Sakura AI Engine usage source", () => {
  test("shows the Free plan label without inventing a request count", async () => {
    const source = createSakuraUsageSource();
    expect(source).toMatchObject({ id: "sakura-ai-engine-plan", label: "Sakura AI Engine", providers: ["paseo-harness"] });
    const report = await source.fetch({});
    expect(report).toEqual(sakuraUsageReport());
    expect(report).toMatchObject({ status: "available", planLabel: "Free", windows: [] });
    if (report.status !== "available") throw new Error("expected an available report");
    expect(report.details?.[0]?.value).toContain("3,000");
  });
});
