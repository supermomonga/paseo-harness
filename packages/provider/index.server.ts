import type { PluginServerContext } from "@getpaseo/plugin/server";
import { PROVIDER_ID } from "./server/protocol.js";
import { AgentStateStore } from "./server/agent-state.js";
import { runAdminAction } from "./server/admin.js";
import { catalogRevision } from "./server/catalog-revision.js";
import { registerAgentUi } from "./server/agent-ui.js";
import { ChildAgents } from "./server/children.js";
import { QuotaStore, registerQuota } from "./server/quota.js";
import { agentsUsingRouters, RouterHub } from "./server/router.js";
import { createModelsHandlers } from "./server/models.js";
import { createRouterPlusPassUsageSource, createSakuraUsageSource, createUsageSource } from "./server/usage.js";
import { SessionDirectory } from "./server/connection.js";
import { errorMessage } from "./server/errors.js";
import { BUNDLE_VERSION } from "./server/generated/bundle-files.js";
import { PaseoApiHolder, servicePaseoOf } from "./server/paseo-api.js";
import { createProvider } from "./server/provider.js";
import { createRuntimeSetupHandlers } from "./server/runtime-setup.js";
import { ManagedRuntimeInstaller } from "./server/runtime/installer.js";
import { harnessHome, OVERRIDE_ENV } from "./server/runtime/layout.js";
import { registerProfiles } from "./server/profiles/handlers.js";
import { HarnessProfiles } from "./server/profiles/service.js";
import { provisionProfile } from "./server/runtime/profile.js";
import { goalSettingsApplyRpc, goalSettingsRpc, pluginSettingsApplyRpc, pluginSettingsRpc, systemPromptApplyRpc, webSettingsApplyRpc } from "./shared/plugin-settings.js";
import { modelsApplyRpc, modelsDiscoverRpc, modelsViewRpc, routeModelsRpc } from "./shared/models.js";
import { runtimeInstallRpc, runtimeRemoveRpc, runtimeStatusRpc } from "./shared/runtime.js";
import { routerApplyRpc, routerSettingsRpc, routerStatusRpc } from "./shared/router.js";
import { MemoryProjectDirectory, registerMemoryUi } from "./server/memory.js";
import { registerInstructionsUi } from "./server/instructions.js";
import { checkWorkspaceArchive } from "./server/workspace-archive.js";
import { UsageTargets } from "./server/usage-target.js";

const log = (level: "info" | "warn" | "error", message: string) =>
  (level === "error" ? console.error : level === "warn" ? console.warn : console.log)(`[paseo-harness] ${message}`);

export default function contribute(server: PluginServerContext): () => void {
  const environment = process.env;
  const api = new PaseoApiHolder();
  const servicePaseo = servicePaseoOf(server);
  if (servicePaseo !== undefined) api.rememberService(servicePaseo);
  const directory = new SessionDirectory();
  const states = new AgentStateStore();
  const quotas = new QuotaStore();
  const router = new RouterHub(quotas);
  const usageTargets = new UsageTargets();
  const memory = new MemoryProjectDirectory();
  const profiles = new HarnessProfiles(environment, log);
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

  // Paseo hands its API to hooks, not to provider connections (ADR 7). Paseo 0.23's `server.paseo`
  // already seeds the holder; notification hooks still seed it on older releases. They are used
  // because an `agent.open.before` hook makes Paseo reopen every open agent when the plugin loads.
  server.addHook("agent.create.after", async (_payload, { paseo }) => {
    api.remember(paseo);
  });
  server.addHook("agent.turn.before", async (_payload, { paseo }) => {
    api.remember(paseo);
  });
  // Children created with `subagent` are archived together with their parent.
  server.addHook("agent.archive.after", async ({ agent }, { paseo }) => {
    api.remember(paseo);
    states.forget(agent.id);
    await children.archiveChildrenOf(agent.id).catch((error) => log("warn", `Archiving subagents of ${agent.id} failed: ${errorMessage(error)}`));
  });
  // Paseo's own archive checks do not know about dsh background jobs or the projectless
  // workspace auto memory that Paseo's managed-folder deletion leaves behind (ADR 50).
  server.addHook("workspace.archive.before", async ({ workspace }, { paseo, signal }) => {
    const warnings = await checkWorkspaceArchive(workspace, {
      paseo,
      states,
      home: harnessHome(environment),
      signal,
    });
    return warnings.length > 0 ? { warnings } : undefined;
  });

  server.registerProvider(
    createProvider({
      api,
      children,
      installer,
      directory,
      states,
      quotas,
      router,
      usageTargets,
      memory,
      profiles,
      log,
      environment,
      catalogRevision: () => catalogRevision(harnessHome(environment), BUNDLE_VERSION),
    }),
  );

  registerAgentUi(server, directory, states);
  registerMemoryUi(server, memory, environment);
  registerInstructionsUi(server, environment);
  const stopProfiles = registerProfiles(server, profiles, environment, log);
  const stopQuota = registerQuota(server, quotas, environment, (message) => log("warn", message), usageTargets);

  const setup = createRuntimeSetupHandlers(installer, environment);
  server.handle(runtimeStatusRpc, () => setup.status());
  server.handle(runtimeInstallRpc, () => setup.install());
  server.handle(runtimeRemoveRpc, () => setup.remove());

  // Global's settings go through the profiles, because some of them build on what Global says (ADR 65).
  const changeGlobal: typeof runAdminAction = (action) => profiles.changeGlobal(action);
  const models = createModelsHandlers(environment, changeGlobal);
  server.handle(modelsViewRpc, () => models.view());
  server.handle(modelsApplyRpc, async (input, { paseo }) => {
    const result = await models.apply(input);
    // Paseo keeps the model list it discovered; a saved change has it discover the list again.
    if (result.completed > 0)
      void (servicePaseo ?? paseo).providers.refresh({ providers: [PROVIDER_ID] }).catch((error: unknown) => log("warn", `Refreshing the model list failed: ${errorMessage(error)}`));
    return result;
  });
  server.handle(modelsDiscoverRpc, (input) => models.discover(input));
  server.handle(routeModelsRpc, (input) => models.routeModels(input));
  server.handle(goalSettingsRpc, () => runAdminAction({ kind: "goals.settings" }, environment));
  server.handle(goalSettingsApplyRpc, (input) => changeGlobal({ kind: "goals.apply", maxRounds: input.maxRounds, version: input.version }));
  server.handle(pluginSettingsRpc, () => runAdminAction({ kind: "plugins.settings" }, environment));
  server.handle(pluginSettingsApplyRpc, (input) => changeGlobal({ kind: "plugins.apply", ns: input.ns, ops: input.ops, version: input.version }));
  server.handle(webSettingsApplyRpc, (input) =>
    changeGlobal({
      kind: "web.apply",
      version: input.version,
      ...(input.search !== undefined ? { search: input.search } : {}),
      ...(input.fetch !== undefined ? { fetch: input.fetch } : {}),
      ...(input.timeouts !== undefined ? { timeouts: input.timeouts } : {}),
      ...(input.keys !== undefined ? { keys: input.keys } : {}),
    }),
  );
  server.handle(systemPromptApplyRpc, (input) => changeGlobal({ kind: "systemPrompt.apply", changes: input.changes, version: input.version }));
  // Model Routers (ADR 35): saved Routers reach running sessions at once, and Paseo lists them again.
  server.handle(routerSettingsRpc, () => runAdminAction({ kind: "router.settings" }, environment));
  server.handle(routerApplyRpc, async (input, { paseo }) => {
    const result = await changeGlobal({ kind: "router.apply", routers: input.routers, version: input.version });
    router.config(result.routers);
    void (servicePaseo ?? paseo).providers.refresh({ providers: [PROVIDER_ID] }).catch((error: unknown) => log("warn", `Refreshing the model list failed: ${errorMessage(error)}`));
    return result;
  });
  server.handle(routerStatusRpc, async (_input, { paseo }) => {
    const inUse = await agentsUsingRouters(paseo, router).catch(() => Object.fromEntries(router.running()));
    return { ...router.state(), inUse };
  });
  server.registerUsageSource(createUsageSource(environment, usageTargets));
  server.registerUsageSource(createSakuraUsageSource(environment, usageTargets));
  server.registerUsageSource(createRouterPlusPassUsageSource(environment, usageTargets));

  return () => {
    stopProfiles();
    stopQuota();
    router.dispose();
  };
}
