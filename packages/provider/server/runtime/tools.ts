import { existsSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { HarnessError } from "../errors.js";
import type { HarnessLaunch } from "../harness-process.js";
import { managedLayout, OVERRIDE_ENV } from "./layout.js";

/** pnpm and the `skills` CLI, as dsh's plugin manager and the Harness profiles tab run them (ADR 66). */
export interface Tools {
  /** The directory with the `pnpm` command, put first in dsh's PATH. */
  readonly bin: string;
  readonly pnpmCli: string;
  readonly skillsCli: string;
}

export const toolsIn = (prefix: string): Tools => ({
  bin: join(prefix, "node_modules", ".bin"),
  pnpmCli: join(prefix, "node_modules", "pnpm", "bin", "pnpm.mjs"),
  skillsCli: join(prefix, "node_modules", "skills", "bin", "cli.mjs"),
});

/** The Managed Runtime's tools, or the ones an override names. Only managing plugins and Skills needs them. */
export function resolveTools(environment: NodeJS.ProcessEnv = process.env): Tools {
  const override = environment[OVERRIDE_ENV.tools];
  const prefix = override && isAbsolute(override) ? override : managedLayout(environment)?.tools.prefix;
  const tools = prefix === undefined ? undefined : toolsIn(prefix);
  if (tools === undefined || !existsSync(tools.pnpmCli) || !existsSync(tools.skillsCli))
    throw new HarnessError(
      "TOOLS_NOT_INSTALLED",
      environment[OVERRIDE_ENV.node] || override
        ? `Managing dsh plugins and Skills needs pnpm and skills. Set ${OVERRIDE_ENV.tools} to a directory whose node_modules has both.`
        : "Managing dsh plugins and Skills needs pnpm and skills. Install the runtime from Settings → Plugins → Paseo Harness → Runtime.",
    );
  return tools;
}

/** The environment that gives dsh and the `skills` CLI the tools and the runtime's Node.js. */
export const toolsEnvironment = (tools: Tools, launch: Pick<HarnessLaunch, "node">, environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({
  ...environment,
  PATH: [tools.bin, dirname(launch.node), environment.PATH ?? ""].join(delimiter),
  GIT_TERMINAL_PROMPT: "0",
});
