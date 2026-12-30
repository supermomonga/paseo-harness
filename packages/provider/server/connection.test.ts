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

// Provider capabilities Paseo 0.22.2 offers to a direct provider.
const PASEO_0_22_HOST_CAPABILITIES = [
  "prompt.message",
  "prompt.command",
  "prompt.image",
  "prompt.output_schema",
  "prompt.steer",
  "session.can_stop_runtime",
  "session.archive",
  "session.configure",
  "session.launch_wrap",
  "session.list",
  "session.metrics",
  "session.persistence",
  "session.revert.both",
  "session.revert.conversation",
  "session.revert.files",
  "session.subsession",
  "session.unarchive",
  "permission",
  "permission.tool_policy",
  "request.cancel",
  "timeline.plugin",
] as const;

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
        openProfile: async () => {
          throw new Error("not used");
        },
        holdProfile: () => () => {},
        log: () => {},
      },
      new SessionDirectory(),
    );
    expect(connection.capabilities).toEqual(["permission", "permission.tool_policy"]);
    await connection.close();
  });

  test("negotiates only the supported subset of Paseo 0.22.2 host capabilities", async () => {
    const api = new PaseoApiHolder();
    const connection = await connectHarness(
      {
        versions: [PROVIDER_PROTOCOL_VERSION],
        capabilities: [...PASEO_0_22_HOST_CAPABILITIES, "future.capability"],
      },
      {
        api,
        children: new ChildAgents(api, () => {}),
        resolveLaunch: async () => {
          throw new Error("not used");
        },
        openProfile: async () => {
          throw new Error("not used");
        },
        holdProfile: () => () => {},
        log: () => {},
      },
      new SessionDirectory(),
    );
    expect(connection.capabilities).toEqual([
      "prompt.message",
      "prompt.command",
      "prompt.image",
      "prompt.output_schema",
      "prompt.steer",
      "session.can_stop_runtime",
      "session.archive",
      "session.configure",
      "session.launch_wrap",
      "session.metrics",
      "session.persistence",
      "session.revert.conversation",
      "session.unarchive",
      "permission",
      "permission.tool_policy",
      "request.cancel",
    ]);
    await connection.close();
  });

  test("answers sessions with an empty list without starting dsh", async () => {
    let launches = 0;
    const api = new PaseoApiHolder();
    const connection = await connectHarness(
      { versions: [PROVIDER_PROTOCOL_VERSION], capabilities: [...PASEO_0_22_HOST_CAPABILITIES] },
      {
        api,
        children: new ChildAgents(api, () => {}),
        resolveLaunch: async () => {
          launches += 1;
          throw new Error("dsh must not start");
        },
        openProfile: async () => {
          launches += 1;
          throw new Error("dsh must not start");
        },
        holdProfile: () => () => {},
        log: () => {},
      },
      new SessionDirectory(),
    );
    try {
      const events: unknown[] = [];
      connection.onEvent((event) => events.push(event));
      await connection.send({ type: "sessions", requestId: "sessions-1" });
      expect(events).toEqual([{ type: "sessions", requestId: "sessions-1", sessions: [] }]);
      expect(launches).toBe(0);
    } finally {
      await connection.close();
    }
  });

  test("connecting and closing does not resolve or start the runtime", async () => {
    let launches = 0;
    const api = new PaseoApiHolder();
    const connection = await connectHarness(
      { versions: [PROVIDER_PROTOCOL_VERSION], capabilities: [...PASEO_0_22_HOST_CAPABILITIES] },
      {
        api,
        children: new ChildAgents(api, () => {}),
        resolveLaunch: async () => {
          launches += 1;
          throw new Error("dsh must not start");
        },
        openProfile: async () => {
          launches += 1;
          throw new Error("dsh must not start");
        },
        holdProfile: () => () => {},
        log: () => {},
      },
      new SessionDirectory(),
    );
    await connection.close();
    expect(launches).toBe(0);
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
        resolveLaunch: async () => {
          throw new Error("not used");
        },
        openProfile: async () => ({
          launch: { node: process.execPath, entry: script, home: directory },
          env: {},
          profile: { id: "default", name: "default", chosen: false, choices: [] },
        }),
        holdProfile: () => () => {},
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
