import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { PROVIDER_ID } from "@supermomonga/paseo-harness-protocol";
import { ChildAgents } from "./server/children.js";
import { createModelsHandlers } from "./server/models.js";
import { createUsageSource } from "./server/usage.js";
import { SessionDirectory } from "./server/connection.js";
import { errorMessage } from "./server/errors.js";
import { BUNDLE_VERSION } from "./server/generated/bundle-files.js";
import { PaseoApiHolder } from "./server/paseo-api.js";
import { createProvider } from "./server/provider.js";
import { createRuntimeSetupHandlers } from "./server/runtime-setup.js";
import { ManagedRuntimeInstaller } from "./server/runtime/installer.js";
import { harnessHome, OVERRIDE_ENV } from "./server/runtime/layout.js";
import { profileDirectory, provisionProfile } from "./server/runtime/profile.js";
import { deepseekKeyRpc, modelsViewRpc } from "./shared/models.js";
import { runtimeInstallRpc, runtimeRemoveRpc, runtimeStatusRpc } from "./shared/runtime.js";

const log = (level: "info" | "warn" | "error", message: string) =>
  (level === "error" ? console.error : level === "warn" ? console.warn : console.log)(`[paseo-harness] ${message}`);

export default function contribute(server: PluginServerContext): () => void {
  const environment = process.env;
  const api = new PaseoApiHolder();
  const directory = new SessionDirectory();
  const children = new ChildAgents(api, (parentId, notice) => {
    if (!directory.deliver(parentId, notice))
      log("warn", `Subagent ${notice.name} settled, but its parent ${parentId} has no open session.`);
  });

  const installer = new ManagedRuntimeInstaller({
    provisionProfile: (layout, report) => {
      const override = environment[OVERRIDE_ENV.node] && environment[OVERRIDE_ENV.dsh];
      return provisionProfile({
        home: harnessHome(environment),
        node: override ? environment[OVERRIDE_ENV.node]! : layout.node.executable,
        entry: override ? environment[OVERRIDE_ENV.dsh]! : layout.dsh.entry,
        environment,
        report,
      });
    },
  });

  // Paseo hands its API to hooks, not to provider connections (ADR 7). This hook also records each
  // agent's labels, which carry the subagent depth and name of children created with `subagent`.
  server.addHook("agent.open.before", async ({ request }, { paseo }) => {
    api.remember(paseo);
    if (request.provider === PROVIDER_ID) api.rememberLabels(request.agentId, request.labels);
    return undefined;
  });
  // Children created with `subagent` are archived together with their parent.
  server.addHook("agent.archive.after", async ({ agent }, { paseo }) => {
    api.remember(paseo);
    await children.archiveChildrenOf(agent.id).catch((error) => log("warn", `Archiving subagents of ${agent.id} failed: ${errorMessage(error)}`));
  });

  server.registerProvider(
    createProvider({
      api,
      children,
      installer,
      directory,
      log,
      environment,
      async catalogRevision() {
        const home = harnessHome(environment);
        const files = [join(profileDirectory(home), "cordis.patch.yml"), join(home, "cordis.patch.yml"), join(home, ".credentials.yaml"), join(home, ".env")];
        const stamps = await Promise.all(files.map((file) => stat(file).then((s) => s.mtimeMs, () => 0)));
        return `${BUNDLE_VERSION}:${stamps.join(",")}`;
      },
    }),
  );

  const setup = createRuntimeSetupHandlers(installer, environment);
  server.handle(runtimeStatusRpc, () => setup.status());
  server.handle(runtimeInstallRpc, () => setup.install());
  server.handle(runtimeRemoveRpc, () => setup.remove());

  const models = createModelsHandlers(environment);
  server.handle(modelsViewRpc, () => models.view());
  server.handle(deepseekKeyRpc, (input) => models.deepseekKey(input));
  server.registerUsageSource(createUsageSource(environment));

  return () => {};
}
