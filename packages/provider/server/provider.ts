import type {
  ProviderInspection,
  ProviderInstallation,
  ProviderRegistration,
  ProviderUpdateCheck,
} from "@getpaseo/plugin/server/provider";
import { PROVIDER_ID } from "@supermomonga/paseo-harness-protocol";
import { connectHarness, SessionDirectory, type ConnectionDependencies } from "./connection.js";
import { errorMessage } from "./errors.js";
import { installedRuntime, type ManagedRuntimeInstaller } from "./runtime/installer.js";
import { OVERRIDE_ENV } from "./runtime/layout.js";
import { MANAGED_DSH_VERSION, MANAGED_NODE_VERSION } from "./runtime/pins.js";
import { resolveRuntime } from "./runtime/resolve.js";

const DOCS_URL = "https://github.com/supermomonga/paseo-harness#readme";
const PINNED_LABEL = `dsh ${MANAGED_DSH_VERSION} (Node.js ${MANAGED_NODE_VERSION})`;

export interface ProviderDependencies extends Omit<ConnectionDependencies, "resolveLaunch"> {
  readonly installer: ManagedRuntimeInstaller;
  readonly directory: SessionDirectory;
  /** Changes when anything that shapes the catalog changes, such as the Routes in the Harness Home. */
  catalogRevision(): Promise<string>;
  readonly environment?: NodeJS.ProcessEnv;
}

export function createProvider(dependencies: ProviderDependencies): ProviderRegistration {
  const environment = dependencies.environment ?? process.env;
  return {
    id: PROVIDER_ID,
    label: "Paseo Harness",
    description: "DeepSeek Harness (dsh) as a Paseo-dedicated agent",
    icon: "icon.svg",
    docsUrl: DOCS_URL,
    launchWrap: true,
    catalogRefresh: "on_demand",
    async getCatalogCacheKey() {
      const runtime = await resolveRuntime(environment).catch(() => undefined);
      return `${runtime?.source ?? "none"}:${runtime?.entry ?? ""}:${await dependencies.catalogRevision()}`;
    },
    async status() {
      try {
        const runtime = await resolveRuntime(environment);
        return {
          available: true,
          diagnostic:
            runtime.source === "override"
              ? `Runtime: ${OVERRIDE_ENV.node} and ${OVERRIDE_ENV.dsh}\nHarness Home: ${runtime.home}`
              : `Runtime: ${PINNED_LABEL}\nHarness Home: ${runtime.home}`,
        };
      } catch (error) {
        return { available: false, diagnostic: errorMessage(error) };
      }
    },
    installation: createInstallation(dependencies.installer, environment),
    connect: (request) =>
      connectHarness(request, { ...dependencies, resolveLaunch: () => resolveRuntime(environment) }, dependencies.directory),
  };
}

function createInstallation(installer: ManagedRuntimeInstaller, environment: NodeJS.ProcessEnv): ProviderInstallation {
  const overridden = () => Boolean(environment[OVERRIDE_ENV.node] || environment[OVERRIDE_ENV.dsh]);
  return {
    installUrl: DOCS_URL,
    updateUrl: DOCS_URL,
    async inspect(): Promise<ProviderInspection> {
      if (overridden()) return { status: "installed", version: `${OVERRIDE_ENV.dsh} override` };
      const layout = installer.layout();
      if (layout === undefined) return { status: "not_installed" };
      const installed = await installedRuntime(layout);
      if (installed.dsh === undefined || installed.node === undefined) return { status: "not_installed" };
      return { status: "installed", version: `dsh ${installed.dsh} (Node.js ${installed.node})` };
    },
    async checkForUpdates(): Promise<ProviderUpdateCheck> {
      if (overridden())
        return { status: "unknown", message: "The runtime comes from the environment; the plugin updates only its own." };
      const layout = installer.layout();
      if (layout === undefined) return { status: "unknown", message: "No Managed Runtime for this platform" };
      const installed = await installedRuntime(layout);
      return installed.pinned
        ? { status: "current" }
        : { status: "available", versions: [PINNED_LABEL], message: "This plugin release pins another runtime." };
    },
    async update({ report, signal }) {
      if (overridden())
        return { status: "failed", message: "The runtime comes from the environment; update it there." };
      const started = installer.start((line) => report({ type: "message", text: `${line}\n` }));
      if (!started) report({ type: "message", text: "Setup is already running; waiting for it.\n" });
      const abort = () => report({ type: "message", text: "Paseo stopped waiting; setup continues in the plugin.\n" });
      signal.addEventListener("abort", abort, { once: true });
      await installer.settled();
      signal.removeEventListener("abort", abort);
      const state = installer.state();
      return state.state === "failed"
        ? { status: "failed", message: state.message }
        : { status: "succeeded", message: "New sessions use the installed runtime." };
    },
  };
}
