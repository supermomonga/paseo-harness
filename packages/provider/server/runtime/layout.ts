import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import {
  MANAGED_DSH_PACKAGE,
  MANAGED_NODE_ARCHIVES,
  MANAGED_NODE_VERSION,
  MANAGED_TOOLS,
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
  /** An absolute path to a directory whose `node_modules` has pnpm and `skills`, for managing dsh plugins and Skills. */
  tools: "PASEO_HARNESS_TOOLS",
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
  /** The directory whose `npm ci` installed dsh from the lock (ADR 29). */
  readonly prefix: string;
  /** dsh's entry script, run with the managed Node.js. */
  readonly entry: string;
}

export interface ToolsComponent {
  readonly version: string;
  /** The directory whose `npm ci` installed pnpm and `skills` from the lock (ADR 66). */
  readonly prefix: string;
}

export interface ManagedLayout {
  readonly root: string;
  readonly runtimes: string;
  readonly platform: ManagedPlatform;
  readonly node: NodeComponent;
  readonly dsh: DshComponent;
  readonly tools: ToolsComponent;
}

/** One version for the pair, naming its directory. */
const TOOLS_VERSION = `pnpm-${MANAGED_TOOLS.pnpm}-skills-${MANAGED_TOOLS.skills}`;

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
      entry: join(dshPrefix, "node_modules", "@deepseek-ai", "dsh", "lib", "bin.js"),
    },
    tools: { version: TOOLS_VERSION, prefix: join(runtimes, `tools-${TOOLS_VERSION}`) },
  };
}

/** The Harness Home: the plugin's own DSH_HOME. */
export function harnessHome(environment: NodeJS.ProcessEnv = process.env): string {
  const override = environment[OVERRIDE_ENV.home];
  if (override !== undefined && override !== "" && isAbsolute(override)) return override;
  return join(dataRoot(environment), "home");
}
