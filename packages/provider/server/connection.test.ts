import { describe, expect, test } from "bun:test";
import { PROVIDER_PROTOCOL_VERSION } from "@getpaseo/plugin/server/provider";
import { ChildAgents } from "./children.js";
import { connectHarness, SessionDirectory } from "./connection.js";
import { PaseoApiHolder } from "./paseo-api.js";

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
});
