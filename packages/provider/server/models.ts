import { join } from "node:path";
import type { RpcInput } from "@getpaseo/plugin";
import type { modelsApplyRpc, modelsDiscoverRpc, ModelsView, routeModelsRpc } from "../shared/models.js";
import { runAdminAction } from "./admin.js";
import { errorMessage } from "./errors.js";
import { harnessHome } from "./runtime/layout.js";
import { profileDirectory } from "./runtime/profile.js";

/**
 * RPC handlers behind the Models settings tab. Each runs in a short-lived dsh process, so settings
 * go through dsh's settings service and keys through its credential store (ADR 10, ADR 17).
 */
export function createModelsHandlers(environment: NodeJS.ProcessEnv = process.env, change: typeof runAdminAction = runAdminAction) {
  return {
    async view(): Promise<ModelsView> {
      try {
        const snapshot = await runAdminAction({ kind: "models.snapshot" }, environment);
        return { status: "ready", snapshot, patchFile: join(profileDirectory(harnessHome(environment)), "cordis.patch.yml") };
      } catch (error) {
        return { status: "unavailable", message: errorMessage(error) };
      }
    },
    apply(input: RpcInput<typeof modelsApplyRpc>) {
      return change({ kind: "models.apply", steps: input.steps, versions: input.versions }, environment);
    },
    discover(input: RpcInput<typeof modelsDiscoverRpc>) {
      return runAdminAction({ kind: "models.discover", settingsNs: input.settingsNs, request: input.request }, environment);
    },
    routeModels(input: RpcInput<typeof routeModelsRpc>) {
      return runAdminAction({ kind: "route.models", provider: input.provider, ...(input.apiKey ? { apiKey: input.apiKey } : {}) }, environment);
    },
  };
}
