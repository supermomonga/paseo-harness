import type { RuntimeStatus } from "../shared/runtime.js";
import { errorMessage } from "./errors.js";
import { installedRuntime, type ManagedRuntimeInstaller } from "./runtime/installer.js";
import { harnessHome, OVERRIDE_ENV } from "./runtime/layout.js";
import { MANAGED_DSH_VERSION, MANAGED_NODE_VERSION, MANAGED_TOOLS } from "./runtime/pins.js";
import { profileStatus } from "./runtime/profile.js";
import { resolveRuntime } from "./runtime/resolve.js";

/** RPC handlers behind the Runtime settings tab. Clients never pass paths, URLs, or versions. */
export function createRuntimeSetupHandlers(installer: ManagedRuntimeInstaller, environment: NodeJS.ProcessEnv = process.env) {
  return {
    async status(): Promise<RuntimeStatus> {
      const home = harnessHome(environment);
      const layout = installer.layout();
      const installed = layout ? await installedRuntime(layout) : { pinned: false };
      const profile = await profileStatus(home);
      const overridden = Boolean(environment[OVERRIDE_ENV.node] || environment[OVERRIDE_ENV.dsh]);
      let ready = true;
      let problem: string | undefined;
      try {
        await resolveRuntime(environment);
      } catch (error) {
        ready = false;
        problem = errorMessage(error);
      }
      return {
        source: overridden ? "override" : installed.pinned ? "managed" : "none",
        pinned: { dsh: MANAGED_DSH_VERSION, node: MANAGED_NODE_VERSION, pnpm: MANAGED_TOOLS.pnpm, skills: MANAGED_TOOLS.skills },
        installed: {
          ...("dsh" in installed && installed.dsh ? { dsh: installed.dsh } : {}),
          ...("node" in installed && installed.node ? { node: installed.node } : {}),
          tools: "tools" in installed && installed.tools === true,
        },
        ready,
        ...(problem ? { problem } : {}),
        home,
        ...(profile.state === "ready" && profile.bundleVersion ? { bundleVersion: profile.bundleVersion } : {}),
        setup: installer.state(),
        output: installer.output(),
      };
    },
    install(): { started: boolean } {
      return { started: installer.start() };
    },
    async remove(): Promise<{ removed: boolean }> {
      await installer.remove();
      return { removed: true };
    },
  };
}
