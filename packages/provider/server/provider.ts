import { existsSync } from "node:fs";
import { isAbsolute } from "node:path";
import type {
  ProviderInspection,
  ProviderInstallation,
  ProviderRegistration,
  ProviderUpdateCheck,
} from "@getpaseo/plugin/server/provider";
import { PROFILE_NAME, PROVIDER_ID } from "./protocol.js";
import { connectHarness, SessionDirectory, type ConnectionDependencies } from "./connection.js";
import { errorMessage } from "./errors.js";
import { installedRuntime, type ManagedRuntimeInstaller } from "./runtime/installer.js";
import { managedLayout, OVERRIDE_ENV } from "./runtime/layout.js";
import { MANAGED_DSH_VERSION, MANAGED_NODE_VERSION, MANAGED_TOOLS } from "./runtime/pins.js";
import { resolveRuntime } from "./runtime/resolve.js";
import type { HarnessProfiles } from "./profiles/service.js";

const DOCS_URL = "https://github.com/supermomonga/paseo-harness#readme";
const PINNED_LABEL = `dsh ${MANAGED_DSH_VERSION} (Node.js ${MANAGED_NODE_VERSION}, pnpm ${MANAGED_TOOLS.pnpm}, skills ${MANAGED_TOOLS.skills})`;

export interface ProviderDependencies extends Omit<ConnectionDependencies, "resolveLaunch" | "openProfile" | "holdProfile"> {
  readonly profiles: Pick<HarnessProfiles, "open" | "hold">;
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
    command: providerCommand(environment),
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
      connectHarness(
        request,
        {
          ...dependencies,
          resolveLaunch: () => resolveRuntime(environment),
          openProfile: (options) => dependencies.profiles.open(options),
          holdProfile: (id) => dependencies.profiles.hold(id),
        },
        dependencies.directory,
      ),
  };
}

/**
 * The command Paseo resolves for this provider. The plugin launches dsh itself, but Paseo builds a
 * session's usage scope from a resolved provider launch (ADR 52). Use the real Managed Runtime when
 * it is installed; otherwise point at the running Node.js so Paseo still asks `status()` for setup.
 */
export function providerCommand(environment: NodeJS.ProcessEnv = process.env): readonly [string, ...string[]] {
  const overrideNode = environment[OVERRIDE_ENV.node];
  const overrideDsh = environment[OVERRIDE_ENV.dsh];
  if (overrideNode && overrideDsh && isAbsolute(overrideNode) && isAbsolute(overrideDsh) && existsSync(overrideNode) && existsSync(overrideDsh))
    return [overrideNode, overrideDsh, "--profile", PROFILE_NAME];
  const layout = managedLayout(environment);
  if (layout && existsSync(layout.node.executable) && existsSync(layout.dsh.entry))
    return [layout.node.executable, layout.dsh.entry, "--profile", PROFILE_NAME];
  return [process.execPath];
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
