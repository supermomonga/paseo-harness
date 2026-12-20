import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROVIDER_PROTOCOL_VERSION } from "@getpaseo/plugin/server/provider";
import { ChildAgents } from "./children.js";
import { connectHarness, SessionDirectory } from "./connection.js";
import { HARNESS_PROTOCOL_VERSION } from "./protocol.js";
import { PaseoApiHolder } from "./paseo-api.js";
import { UsageTargets } from "./usage-target.js";

describe("provider capabilities", () => {
  test("negotiates permission.tool_policy with Paseo 0.21 and ignores unknown capabilities", async () => {
    const api = new PaseoApiHolder();
    const connection = await connectHarness(
      {
        versions: [PROVIDER_PROTOCOL_VERSION],
        capabilities: ["permission", "permission.tool_policy", "future.capability"],
      },
      {
        api,
        children: new ChildAgents(api, () => {}),
        resolveLaunch: async () => {
          throw new Error("not used");
        },
        log: () => {},
      },
      new SessionDirectory(),
    );
    expect(connection.capabilities).toEqual(["permission", "permission.tool_policy"]);
    await connection.close();
  });

  test("forwards a session's usage target and forgets it when the session ends", async () => {
    const directory = mkdtempSync(join(tmpdir(), "ph-usage-target-"));
    const script = join(directory, "session.mjs");
    writeFileSync(
      script,
      `process.stdout.write(JSON.stringify({ type: "ready", protocol: ${HARNESS_PROTOCOL_VERSION}, bundleVersion: "test" }) + "\\n");
process.stdin.setEncoding("utf8");
let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  for (;;) {
    const newline = buffer.indexOf("\\n");
    if (newline < 0) return;
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    const message = JSON.parse(line);
    if (message.type === "input" && message.input?.type === "session.open")
      process.stdout.write(JSON.stringify({ type: "usage.target", provider: "commandcode" }) + "\\n");
  }
});
process.stdin.resume();
`,
    );
    const targets = new UsageTargets();
    const api = new PaseoApiHolder();
    const connection = await connectHarness(
      { versions: [PROVIDER_PROTOCOL_VERSION], capabilities: ["session.configure"] },
      {
        api,
        children: new ChildAgents(api, () => {}),
        usageTargets: targets,
        resolveLaunch: async () => ({ node: process.execPath, entry: script, home: directory }),
        log: () => {},
      },
      new SessionDirectory(),
    );
    try {
      await connection.send({
        type: "session.open",
        requestId: "open",
        sessionId: "session-1",
        history: "skip",
        config: { cwd: directory, env: { PASEO_AGENT_ID: "agent-1" }, mcpServers: {}, persist: true },
      } as never);
      const deadline = Date.now() + 5_000;
      while (targets.get("agent-1") !== "commandcode") {
        if (Date.now() > deadline) throw new Error("usage target was not forwarded");
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    } finally {
      await connection.close();
      expect(targets.get("agent-1")).toBeUndefined();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
