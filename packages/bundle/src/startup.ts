import type { Context } from "@deepseek-ai/cordis";
import { exitOnStdinEnd, parseCmdline } from "@deepseek-ai/dsh-cmdline";
import { launchEnvironmentOf } from "@deepseek-ai/dsh-launch-environment";
import { HARNESS_ENV, HARNESS_PROTOCOL_VERSION, PROFILE_NAME, type HarnessRole } from "../../provider/server/protocol.js";
import { Command } from "commander";
import { restrictLaunchEnvironment } from "./stored-credentials.js";

export const name = "paseo-harness-startup";
export const inject = ["cmdlineArgs"];
export const STARTUP_SERVICE = "paseoHarnessStartup";

export interface HarnessStartup {
  readonly role: HarnessRole;
}

declare module "@deepseek-ai/cordis" {
  interface Context {
    paseoHarnessStartup: HarnessStartup;
  }
}

const REFUSAL =
  `The ${PROFILE_NAME} profile runs only under Paseo. Install the paseo-harness plugin in Paseo and ` +
  "choose the paseo-harness provider when creating an agent; Paseo starts this profile for you.";

/**
 * Accepts the launch only when the paseo-harness Provider Plugin started this process (ADR 2). The
 * protocol variables are read from the inherited process environment alone, so a project's `.env`
 * cannot supply them.
 */
export function apply(ctx: Context): void {
  // Provider API keys come only from the settings screen, not the launch environment (ADR 62).
  restrictLaunchEnvironment(ctx);
  const program = new Command()
    .name(`dsh --profile ${PROFILE_NAME}`)
    .description("Serve one Paseo session over the paseo-harness protocol. Started by the paseo-harness Paseo plugin.")
    .helpOption("-h, --help", "show this help");
  program.action(() => {
    const environment = launchEnvironmentOf(ctx);
    const protocol = environment.getFrom(HARNESS_ENV.protocol, ["process"])?.value;
    const role = environment.getFrom(HARNESS_ENV.role, ["process"])?.value;
    if (protocol === undefined || role === undefined) program.error(REFUSAL);
    if (protocol !== String(HARNESS_PROTOCOL_VERSION))
      program.error(
        `The paseo-harness plugin speaks protocol ${protocol}, but this Bundle speaks ${HARNESS_PROTOCOL_VERSION}. Reinstall the runtime from the plugin settings.`,
      );
    if (role !== "session" && role !== "catalog" && role !== "admin") program.error(`Unknown ${HARNESS_ENV.role}: ${role}`);
    if (process.stdin.isTTY) program.error(REFUSAL);
    exitOnStdinEnd(ctx, "paseo-harness.stdin");
    ctx.provide(STARTUP_SERVICE, { role: role as HarnessRole } satisfies HarnessStartup);
  });
  parseCmdline(ctx, program);
}
