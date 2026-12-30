import type { PluginServerContext } from "@getpaseo/plugin/server";
import { globalInstructionsApplyRpc, globalInstructionsRpc } from "../shared/instructions.js";
import { readGlobalInstructions, writeGlobalInstructions } from "./instructions-store.js";
import { harnessHome } from "./runtime/layout.js";

/** Serves the Harness profiles tab's global AGENTS.md editor from the Harness Home. */
export function registerInstructionsUi(server: PluginServerContext, environment: NodeJS.ProcessEnv = process.env): void {
  const home = harnessHome(environment);
  server.handle(globalInstructionsRpc, () => readGlobalInstructions(home));
  server.handle(globalInstructionsApplyRpc, (input) =>
    writeGlobalInstructions(home, input.content, input.expectedRevision),
  );
}
