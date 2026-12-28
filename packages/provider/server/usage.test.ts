import { describe, expect, test } from "bun:test";
import { UsageTargets } from "./usage-target.js";
import { createRouterPlusPassUsageSource, createSakuraUsageSource, routerPlusPassUsageReport, sakuraUsageReport } from "./usage.js";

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

  test("agent popups only discover a source for the active model's provider", async () => {
    const targets = new UsageTargets();
    const sakura = createSakuraUsageSource({}, targets);
    expect(await sakura.discover({ kind: "session", provider: "paseo-harness", model: "commandcode/x", env: { PASEO_AGENT_ID: "agent-1" } })).toEqual([]);
    expect(await createSakuraUsageSource({}, targets).discover({ kind: "session", provider: "paseo-harness", model: "router/flash", env: { PASEO_AGENT_ID: "agent-1" } })).toEqual([]);
  });
});

describe("RouterPlus Pass usage source", () => {
  test("shows the pass and its monthly allowance without inventing a used amount", async () => {
    const source = createRouterPlusPassUsageSource();
    expect(source).toMatchObject({ id: "routerplus-pass-plan", label: "RouterPlus Pass", providers: ["paseo-harness"] });
    const report = await source.fetch({});
    expect(report).toEqual(routerPlusPassUsageReport());
    expect(report).toMatchObject({ status: "available", planLabel: "Pass", windows: [] });
    if (report.status !== "available") throw new Error("expected an available report");
    expect(report.details?.[0]?.value).toContain("$125");
    expect(report.details?.[0]?.value).toContain("$1,500");
  });

  test("agent popups only discover a source for the active model's provider", async () => {
    const targets = new UsageTargets();
    const source = createRouterPlusPassUsageSource({}, targets);
    expect(await source.discover({ kind: "session", provider: "paseo-harness", model: "commandcode/x", env: { PASEO_AGENT_ID: "agent-1" } })).toEqual([]);
    expect(await source.discover({ kind: "session", provider: "paseo-harness", model: "routerplus-pass/deepseek/deepseek-v4.1-flash-1214", env: { PASEO_AGENT_ID: "agent-1" } })).toEqual([]);
  });
});
