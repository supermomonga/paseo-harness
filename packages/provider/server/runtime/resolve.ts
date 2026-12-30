import { access } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { errorMessage, HarnessError } from "../errors.js";
import type { HarnessLaunch } from "../harness-process.js";
import { installedRuntime } from "./installer.js";
import { harnessHome, managedLayout, OVERRIDE_ENV } from "./layout.js";
import { MANAGED_DSH_VERSION, MANAGED_NODE_VERSION, MANAGED_TOOLS } from "./pins.js";
import { ensureProfile } from "./profile.js";

export interface ResolvedRuntime extends HarnessLaunch {
  readonly source: "managed" | "override";
}

/** The runtime a session would use: the override from the environment, or the Managed Runtime. */
export async function resolveRuntime(environment: NodeJS.ProcessEnv = process.env): Promise<ResolvedRuntime> {
  const home = harnessHome(environment);
  const node = environment[OVERRIDE_ENV.node];
  const dsh = environment[OVERRIDE_ENV.dsh];
  if (node || dsh) {
    if (!node || !dsh || !isAbsolute(node) || !isAbsolute(dsh))
      throw new HarnessError(
        "RUNTIME_OVERRIDE_INVALID",
        `Set both ${OVERRIDE_ENV.node} and ${OVERRIDE_ENV.dsh} to absolute paths, or neither.`,
      );
    await access(node).catch(() => {
      throw new HarnessError("RUNTIME_OVERRIDE_INVALID", `${OVERRIDE_ENV.node} points to a missing file: ${node}`);
    });
    await access(dsh).catch(() => {
      throw new HarnessError("RUNTIME_OVERRIDE_INVALID", `${OVERRIDE_ENV.dsh} points to a missing file: ${dsh}`);
    });
    await requireProfile({ home, node, entry: dsh, environment });
    return { source: "override", node, entry: dsh, home };
  }
  const layout = managedLayout(environment);
  if (layout === undefined)
    throw new HarnessError(
      "UNSUPPORTED_PLATFORM",
      `The Managed Runtime is not available on ${process.platform}-${process.arch}. Set ${OVERRIDE_ENV.node} and ${OVERRIDE_ENV.dsh} instead.`,
    );
  const installed = await installedRuntime(layout);
  if (!installed.pinned)
    throw new HarnessError(
      "RUNTIME_NOT_INSTALLED",
      installed.dsh !== undefined || installed.node !== undefined
        ? `This Paseo Harness release needs its runtime updated (dsh ${MANAGED_DSH_VERSION}, Node.js ${MANAGED_NODE_VERSION}, pnpm ${MANAGED_TOOLS.pnpm}, skills ${MANAGED_TOOLS.skills}). Update it from Settings → Plugins → Paseo Harness → Runtime.`
        : `The Paseo Harness runtime (dsh ${MANAGED_DSH_VERSION}, Node.js ${MANAGED_NODE_VERSION}) is not installed. Install it from Settings → Plugins → Paseo Harness → Runtime.`,
    );
  await requireProfile({ home, node: layout.node.executable, entry: layout.dsh.entry, environment });
  return { source: "managed", node: layout.node.executable, entry: layout.dsh.entry, home };
}

/** Refreshes the Harness Profile when a plugin update brought another Bundle, then requires it ready. */
async function requireProfile(options: { home: string; node: string; entry: string; environment: NodeJS.ProcessEnv }): Promise<void> {
  let reason: string;
  try {
    const status = await ensureProfile(options);
    if (status.state === "ready") return;
    reason = status.reason;
  } catch (error) {
    reason = errorMessage(error);
  }
  throw new HarnessError(
    "PROFILE_NOT_READY",
    `The Harness Profile is not ready (${reason}). Run setup from Settings → Plugins → Paseo Harness → Runtime.`,
  );
}
