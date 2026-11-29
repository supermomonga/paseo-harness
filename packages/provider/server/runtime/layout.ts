import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import {
  MANAGED_DSH_PACKAGE,
  MANAGED_NODE_ARCHIVES,
  MANAGED_NODE_VERSION,
  managedPlatform,
  type ManagedPlatform,
  type PinnedArchive,
} from "./pins.js";

/** Environment variables in the daemon's environment that replace parts of the Managed Runtime. */
export const OVERRIDE_ENV = {
  /** An absolute path to a Node.js 24.9+ executable. Set together with `dsh`. */
  node: "PASEO_HARNESS_NODE",
  /** An absolute path to dsh's `lib/bin.js`. Set together with `node`. */
  dsh: "PASEO_HARNESS_DSH",
  /** An absolute path to use as the Harness Home instead of the plugin's data directory. */
  home: "PASEO_HARNESS_HOME",
} as const;

/** The plugin's data directory, outside the plugin checkout so plugin updates keep it. */
export function dataRoot(
  environment: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  const absolute = (value: string | undefined) =>
    value !== undefined && isAbsolute(value) ? value : undefined;
  const base =
    absolute(environment.XDG_DATA_HOME) ??
    (platform === "win32"
      ? (absolute(environment.LOCALAPPDATA) ?? join(homedir(), "AppData", "Local"))
      : join(homedir(), ".local", "share"));
  return join(base, "paseo-harness");
}

export interface NodeComponent {
  readonly version: string;
  readonly archive: PinnedArchive;
  /** Exists only after a verified, complete install. */
  readonly directory: string;
  readonly executable: string;
  readonly npmCli: string;
}

export interface DshComponent {
  readonly version: string;
  /** The npm global prefix dsh is installed into. */
  readonly prefix: string;
  /** dsh's entry script, run with the managed Node.js. */
  readonly entry: string;
}

export interface ManagedLayout {
  readonly root: string;
  readonly runtimes: string;
  readonly platform: ManagedPlatform;
  readonly node: NodeComponent;
  readonly dsh: DshComponent;
}

export function managedLayout(
  environment: NodeJS.ProcessEnv = process.env,
  platform: ManagedPlatform | undefined = managedPlatform(),
): ManagedLayout | undefined {
  if (platform === undefined) return undefined;
  const root = dataRoot(environment);
  const runtimes = join(root, "runtimes");
  const nodeDirectory = join(runtimes, `node-v${MANAGED_NODE_VERSION}-${platform}`);
  const windows = platform.startsWith("win-");
  const dshPrefix = join(runtimes, `dsh-${MANAGED_DSH_PACKAGE.version}`);
  const globalModules = windows ? join(dshPrefix, "node_modules") : join(dshPrefix, "lib", "node_modules");
  return {
    root,
    runtimes,
    platform,
    node: {
      version: MANAGED_NODE_VERSION,
      archive: MANAGED_NODE_ARCHIVES[platform],
      directory: nodeDirectory,
      executable: windows ? join(nodeDirectory, "node.exe") : join(nodeDirectory, "bin", "node"),
      npmCli: windows
        ? join(nodeDirectory, "node_modules", "npm", "bin", "npm-cli.js")
        : join(nodeDirectory, "lib", "node_modules", "npm", "bin", "npm-cli.js"),
    },
    dsh: {
      version: MANAGED_DSH_PACKAGE.version,
      prefix: dshPrefix,
      entry: join(globalModules, "@deepseek-ai", "dsh", "lib", "bin.js"),
    },
  };
}

/** The Harness Home: the plugin's own DSH_HOME. */
export function harnessHome(environment: NodeJS.ProcessEnv = process.env): string {
  const override = environment[OVERRIDE_ENV.home];
  if (override !== undefined && override !== "" && isAbsolute(override)) return override;
  return join(dataRoot(environment), "home");
}
