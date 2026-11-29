import { join } from "node:path";
import type { RpcInput } from "@getpaseo/plugin";
import type { deepseekKeyRpc, ModelsView } from "../shared/models.js";
import { runAdminAction } from "./admin.js";
import { errorMessage } from "./errors.js";
import { harnessHome } from "./runtime/layout.js";
import { profileDirectory } from "./runtime/profile.js";

/** RPC handlers behind the Models settings tab. */
export function createModelsHandlers(environment: NodeJS.ProcessEnv = process.env, onChange: () => void = () => {}) {
  return {
    async view(): Promise<ModelsView> {
      try {
        const [{ deepseek }, { routes }] = await Promise.all([
          runAdminAction({ kind: "credentials.describe" }, environment),
          runAdminAction({ kind: "routes.list" }, environment),
        ]);
        return { status: "ready", deepseek, routes, patchFile: join(profileDirectory(harnessHome(environment)), "cordis.patch.yml") };
      } catch (error) {
        return { status: "unavailable", message: errorMessage(error) };
      }
    },
    async deepseekKey(input: RpcInput<typeof deepseekKeyRpc>) {
      const result =
        input.action === "set"
          ? await runAdminAction({ kind: "credentials.set", ref: "DEEPSEEK_API_KEY", value: input.value }, environment)
          : await runAdminAction({ kind: "credentials.unset", ref: "DEEPSEEK_API_KEY" }, environment);
      onChange();
      return result;
    },
  };
}
