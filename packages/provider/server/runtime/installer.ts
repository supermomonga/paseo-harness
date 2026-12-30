import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { delimiter, dirname, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { errorMessage, HarnessError } from "../errors.js";
import { managedLayout, type ManagedLayout } from "./layout.js";
import { toolsIn } from "./tools.js";
import { DSH_RUNTIME_CHECKSUM, DSH_LOCKED_PACKAGES, DSH_RUNTIME_FILES } from "../generated/dsh-runtime-files.js";
import { TOOLS_RUNTIME_CHECKSUM, TOOLS_RUNTIME_FILES } from "../generated/tools-runtime-files.js";
import { MANAGED_DSH_PACKAGE, MANAGED_TOOLS, managedPlatform, type ManagedPlatform } from "./pins.js";

export type SetupStep = "node" | "dsh" | "tools" | "profile";

export type SetupState =
  | { readonly state: "idle" }
  | {
      readonly state: "running";
      readonly step: SetupStep;
      readonly phase: "download" | "extract" | "install" | "verify";
      readonly receivedBytes?: number;
      readonly totalBytes?: number;
    }
  | { readonly state: "succeeded" }
  | { readonly state: "failed"; readonly code: string; readonly message: string };

const MARKER = ".paseo-harness.json";

interface Marker {
  version: string;
  checksum: string;
}

export interface InstalledRuntime {
  readonly node?: string;
  readonly dsh?: string;
  /** Whether this release's pnpm and `skills` are installed. */
  readonly tools: boolean;
  /** Every pinned component is installed. */
  readonly pinned: boolean;
}

export interface InstallerDependencies {
  readonly layout?: ManagedLayout;
  readonly fetch?: typeof fetch;
  /** Creates or updates the Harness Profile once Node.js and dsh are in place. */
  readonly provisionProfile: (layout: ManagedLayout, report: (line: string) => void) => Promise<void>;
}

function run(file: string, args: string[], options: { env?: NodeJS.ProcessEnv; cwd?: string; timeout?: number } = {}) {
  return new Promise<{ stdout: string; stderr: string }>((resolve, reject) =>
    execFile(
      file,
      args,
      { timeout: options.timeout ?? 600_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true, env: options.env, cwd: options.cwd },
      (error, stdout, stderr) =>
        error ? reject(Object.assign(error, { stdout, stderr })) : resolve({ stdout: stdout.trim(), stderr: stderr.trim() }),
    ),
  );
}

// System tar reads .tar.gz everywhere and .zip on Windows. Windows uses its own bsdtar by path.
function extractArchive(archive: string, destination: string): Promise<unknown> {
  const tar = process.platform === "win32" ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";
  return run(tar, ["-xf", archive, "-C", destination]);
}

const setupFailure = (message: string, cause?: unknown) =>
  new HarnessError("RUNTIME_SETUP_FAILED", message, { cause });

async function readMarker(directory: string): Promise<Marker | undefined> {
  try {
    const parsed = JSON.parse(await readFile(join(directory, MARKER), "utf8")) as Partial<Marker>;
    return typeof parsed.version === "string" && typeof parsed.checksum === "string"
      ? { version: parsed.version, checksum: parsed.checksum }
      : undefined;
  } catch {
    return undefined;
  }
}

export async function installedRuntime(layout: ManagedLayout): Promise<InstalledRuntime> {
  const [node, dsh, tools] = await Promise.all([readMarker(layout.node.directory), readMarker(layout.dsh.prefix), readMarker(layout.tools.prefix)]);
  const nodeOk = node?.checksum === layout.node.archive.sha256;
  const dshOk = dsh?.checksum === DSH_RUNTIME_CHECKSUM;
  return {
    ...(node ? { node: node.version } : {}),
    ...(dsh ? { dsh: dsh.version } : {}),
    tools: tools?.checksum === TOOLS_RUNTIME_CHECKSUM,
    pinned: nodeOk && dshOk && tools?.checksum === TOOLS_RUNTIME_CHECKSUM,
  };
}

/**
 * Installs the pinned Node.js, dsh, pnpm, and `skills`, then provisions the Harness Profile. One job runs at a time
 * per plugin process; a lock directory also guards other processes sharing the data directory.
 */
export class ManagedRuntimeInstaller {
  private current: SetupState = { state: "idle" };
  private readonly listeners = new Set<(state: SetupState) => void>();
  private readonly log: string[] = [];
  private job: Promise<void> | undefined;
  private readonly fetchImpl: typeof fetch;

  constructor(
    private readonly dependencies: InstallerDependencies,
    private readonly environment: NodeJS.ProcessEnv = process.env,
    private readonly platform: ManagedPlatform | null = managedPlatform() ?? null,
  ) {
    this.fetchImpl = dependencies.fetch ?? fetch;
  }

  layout(): ManagedLayout | undefined {
    if (this.dependencies.layout !== undefined) return this.dependencies.layout;
    return this.platform === null ? undefined : managedLayout(this.environment, this.platform);
  }

  state(): SetupState {
    return this.current;
  }

  /** The last lines setup wrote, for the settings screen. */
  output(): string {
    return this.log.join("\n");
  }

  subscribe(listener: (state: SetupState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Starts setup unless it is already running; returns whether it started. */
  start(report?: (line: string) => void): boolean {
    if (this.job !== undefined) return false;
    this.log.length = 0;
    // The settings screen reads the state right after starting, and follows it only while setup runs.
    this.set({ state: "running", step: "node", phase: "verify" });
    this.job = this.install(report)
      .then(
        () => this.set({ state: "succeeded" }),
        (error: unknown) =>
          this.set({
            state: "failed",
            code: error instanceof HarnessError ? error.code : "RUNTIME_SETUP_FAILED",
            message: errorMessage(error),
          }),
      )
      .finally(() => {
        this.job = undefined;
      });
    return true;
  }

  async settled(): Promise<void> {
    await this.job;
  }

  async remove(): Promise<void> {
    if (this.job !== undefined) throw setupFailure("Runtime setup is still running");
    const layout = this.layout();
    if (layout === undefined) return;
    await rm(layout.runtimes, { recursive: true, force: true }).catch((error) => {
      throw setupFailure("The Managed Runtime could not be removed. Stop running sessions and try again.", error);
    });
    this.set({ state: "idle" });
  }

  private set(state: SetupState): void {
    this.current = state;
    for (const listener of this.listeners) listener(state);
  }

  private line(text: string, report?: (line: string) => void): void {
    this.log.push(text);
    if (this.log.length > 400) this.log.splice(0, this.log.length - 400);
    report?.(text);
  }

  private async install(report?: (line: string) => void): Promise<void> {
    const layout = this.layout();
    if (layout === undefined)
      throw new HarnessError("UNSUPPORTED_PLATFORM", "The Managed Runtime is not available on this platform");
    await mkdir(layout.runtimes, { recursive: true });
    const lock = await acquireLock(join(layout.runtimes, ".lock"));
    try {
      await this.installNode(layout, report);
      await this.installDsh(layout, report);
      await this.installTools(layout, report);
      this.set({ state: "running", step: "profile", phase: "install" });
      this.line("Preparing the Harness Profile", report);
      await this.dependencies.provisionProfile(layout, (text) => this.line(text, report));
      await this.removeStale(layout);
    } finally {
      await rm(lock, { recursive: true, force: true });
    }
  }

  private async installNode(layout: ManagedLayout, report?: (line: string) => void): Promise<void> {
    const marker = await readMarker(layout.node.directory);
    if (marker?.checksum === layout.node.archive.sha256) return;
    const staging = await this.staging(layout, "node");
    try {
      const { url, sha256, size } = layout.node.archive;
      const archive = join(staging, url.endsWith(".zip") ? "node.zip" : "node.tar.gz");
      this.set({ state: "running", step: "node", phase: "download", receivedBytes: 0, totalBytes: size });
      this.line(`Downloading Node.js ${layout.node.version}`, report);
      await this.download(url, archive, size, sha256);
      this.set({ state: "running", step: "node", phase: "extract" });
      const extracted = join(staging, "extracted");
      await mkdir(extracted);
      await extractArchive(archive, extracted).catch((error) => {
        throw setupFailure("The Node.js archive could not be extracted", error);
      });
      const entries = await readdir(extracted);
      const top = entries.length === 1 ? join(extracted, entries[0]!) : undefined;
      if (top === undefined || !(await stat(top)).isDirectory()) throw setupFailure("The Node.js archive has an unexpected layout");
      this.set({ state: "running", step: "node", phase: "verify" });
      const executable = join(top, layout.node.executable.slice(layout.node.directory.length + 1));
      const { stdout } = await run(executable, ["--version"], { timeout: 30_000 });
      if (stdout !== `v${layout.node.version}`) throw setupFailure("The downloaded Node.js failed its version check");
      await writeFile(join(top, MARKER), JSON.stringify({ version: layout.node.version, checksum: sha256 }));
      await rm(layout.node.directory, { recursive: true, force: true });
      await rename(top, layout.node.directory);
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }

  /** Installs exactly the locked packages: dsh and its dependencies, each checked against its integrity (ADR 29). */
  private async installDsh(layout: ManagedLayout, report?: (line: string) => void): Promise<void> {
    const marker = await readMarker(layout.dsh.prefix);
    if (marker?.checksum === DSH_RUNTIME_CHECKSUM) return;
    const staging = await this.staging(layout, "dsh");
    try {
      const prefix = join(staging, "prefix");
      await mkdir(prefix);
      for (const [file, contents] of Object.entries(DSH_RUNTIME_FILES)) await writeFile(join(prefix, file), contents);
      this.set({ state: "running", step: "dsh", phase: "install" });
      this.line(`Installing dsh ${MANAGED_DSH_PACKAGE.version} and its dependencies (${DSH_LOCKED_PACKAGES} locked packages) with npm ci`, report);
      await this.npmCi(layout, prefix, "dsh", report);
      this.set({ state: "running", step: "dsh", phase: "verify" });
      const entry = join(prefix, layout.dsh.entry.slice(layout.dsh.prefix.length + 1));
      const { stdout } = await run(layout.node.executable, [entry, "--version"], { env: this.npmEnvironment(layout), timeout: 60_000 });
      if (stdout.trim().split(/\s+/u).at(-1) !== MANAGED_DSH_PACKAGE.version)
        throw setupFailure(`The installed dsh reports version ${stdout}, not ${MANAGED_DSH_PACKAGE.version}`);
      await writeFile(join(prefix, MARKER), JSON.stringify({ version: MANAGED_DSH_PACKAGE.version, checksum: DSH_RUNTIME_CHECKSUM }));
      await rm(layout.dsh.prefix, { recursive: true, force: true });
      await rename(prefix, layout.dsh.prefix);
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }

  /** Installs the locked pnpm and `skills`, which the Harness profiles tab adds dsh plugins and Skills with (ADR 66). */
  private async installTools(layout: ManagedLayout, report?: (line: string) => void): Promise<void> {
    const marker = await readMarker(layout.tools.prefix);
    if (marker?.checksum === TOOLS_RUNTIME_CHECKSUM) return;
    const staging = await this.staging(layout, "tools");
    try {
      const prefix = join(staging, "prefix");
      await mkdir(prefix);
      for (const [file, contents] of Object.entries(TOOLS_RUNTIME_FILES)) await writeFile(join(prefix, file), contents);
      this.set({ state: "running", step: "tools", phase: "install" });
      this.line(`Installing pnpm ${MANAGED_TOOLS.pnpm} and skills ${MANAGED_TOOLS.skills} with npm ci`, report);
      await this.npmCi(layout, prefix, "pnpm and skills", report);
      this.set({ state: "running", step: "tools", phase: "verify" });
      const { pnpmCli, skillsCli } = toolsIn(prefix);
      for (const [name, entry, version] of [["pnpm", pnpmCli, MANAGED_TOOLS.pnpm], ["skills", skillsCli, MANAGED_TOOLS.skills]] as const) {
        const { stdout } = await run(layout.node.executable, [entry, "--version"], { env: this.npmEnvironment(layout), cwd: prefix, timeout: 60_000 });
        if (stdout.trim() !== version) throw setupFailure(`The installed ${name} reports version ${stdout}, not ${version}`);
      }
      await writeFile(join(prefix, MARKER), JSON.stringify({ version: layout.tools.version, checksum: TOOLS_RUNTIME_CHECKSUM }));
      await rm(layout.tools.prefix, { recursive: true, force: true });
      await rename(prefix, layout.tools.prefix);
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }

  private npmEnvironment(layout: ManagedLayout): NodeJS.ProcessEnv {
    return {
      ...this.environment,
      PATH: `${dirname(layout.node.executable)}${delimiter}${this.environment.PATH ?? ""}`,
      npm_config_update_notifier: "false",
      npm_config_fund: "false",
      npm_config_audit: "false",
    };
  }

  /** Installs exactly the packages the lock in `prefix` names. */
  private async npmCi(layout: ManagedLayout, prefix: string, what: string, report?: (line: string) => void): Promise<void> {
    try {
      const { stdout, stderr } = await run(
        layout.node.executable,
        [layout.node.npmCli, "ci", "--omit=dev", "--no-audit", "--no-fund", "--loglevel=error"],
        { env: this.npmEnvironment(layout), cwd: prefix, timeout: 1_800_000 },
      );
      for (const text of [stdout, stderr]) if (text) this.line(text, report);
    } catch (error) {
      const output = (error as { stderr?: string }).stderr ?? "";
      throw setupFailure(`npm could not install ${what}${output ? `:\n${output.slice(-2000)}` : ""}`, error);
    }
  }

  private async staging(layout: ManagedLayout, name: string): Promise<string> {
    const root = join(layout.runtimes, ".staging");
    await mkdir(root, { recursive: true });
    return mkdtemp(join(root, `${name}-`));
  }

  /** Downloads the pinned Node.js archive, checking its size and SHA-256 as it arrives. */
  private async download(url: string, destination: string, size: number, expected: string): Promise<void> {
    let response: Response;
    try {
      response = await this.fetchImpl(url, { redirect: "follow" });
    } catch (error) {
      throw setupFailure(`Cannot download ${url}`, error);
    }
    if (!response.ok || response.body === null) throw setupFailure(`Download of ${url} failed with HTTP ${response.status}`);
    const hash = createHash("sha256");
    let received = 0;
    const meter = new Transform({
      transform: (chunk: Buffer, _encoding, callback) => {
        hash.update(chunk);
        received += chunk.length;
        if (received > size) return callback(setupFailure(`${url} is larger than its pinned size`));
        this.set({ state: "running", step: "node", phase: "download", receivedBytes: received, totalBytes: size });
        callback(null, chunk);
      },
    });
    try {
      await pipeline(
        Readable.fromWeb(response.body as import("node:stream/web").ReadableStream),
        meter,
        createWriteStream(destination, { flags: "wx" }),
      );
    } catch (error) {
      if (error instanceof HarnessError) throw error;
      throw setupFailure(`Download of ${url} was interrupted`, error);
    }
    if (hash.digest("hex") !== expected) throw setupFailure(`${url} does not match its pinned checksum`);
  }

  private async removeStale(layout: ManagedLayout): Promise<void> {
    const keep = new Set([layout.node.directory, layout.dsh.prefix, layout.tools.prefix]);
    for (const entry of await readdir(layout.runtimes)) {
      const path = join(layout.runtimes, entry);
      if (!keep.has(path) && (entry === ".staging" || /^(node-v|dsh-|tools-)/u.test(entry)))
        await rm(path, { recursive: true, force: true }).catch(() => {});
    }
  }
}

// A crashed setup leaves its lock behind; reclaim it only when its owner is gone.
async function acquireLock(lock: string): Promise<string> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await mkdir(lock);
      await writeFile(join(lock, "owner"), String(process.pid));
      return lock;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw setupFailure("Cannot create the runtime directory", error);
    }
    const owner = Number(await readFile(join(lock, "owner"), "utf8").catch(() => ""));
    if (Number.isSafeInteger(owner) && owner > 0 && processExists(owner)) throw setupFailure("Another runtime setup is running");
    await rm(lock, { recursive: true, force: true });
  }
  throw setupFailure("Another runtime setup is running");
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
