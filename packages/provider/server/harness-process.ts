import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { spawnProcess, terminateProcess } from "@getpaseo/plugin/server";
import {
  createLineDecoder,
  encodeMessage,
  HARNESS_ENV,
  HARNESS_PROTOCOL_VERSION,
  PROFILE_NAME,
  type HarnessMessage,
  type HarnessRole,
  type HostMessage,
} from "./protocol.js";
import { HarnessError } from "./errors.js";

/** What it takes to start the Harness Profile. */
export interface HarnessLaunch {
  /** The Node.js executable that runs dsh. */
  readonly node: string;
  /** dsh's entry script. */
  readonly entry: string;
  /** The Harness Home, passed to dsh as DSH_HOME. */
  readonly home: string;
  /** The dsh profile to run; Global's when absent (ADR 65). */
  readonly profile?: string;
  /** Patch files dsh applies after the profile's own, in order; it watches them as it runs. */
  readonly patches?: readonly string[];
}

export interface SpawnHarnessOptions {
  readonly role: HarnessRole;
  readonly cwd: string;
  /** The session's environment. DSH_HOME and the protocol variables are added to it. */
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly wrap?: readonly [string, ...string[]];
  /** How long to wait for the harness's `ready` message. */
  readonly readyTimeoutMs?: number;
}

type ReadyMessage = Extract<HarnessMessage, { type: "ready" }>;

const STDERR_TAIL = 8_000;
/** How long one start may hold the startup turn before the next may begin. */
const TURN_HOLD_MS = 20_000;
/** How often a start that lost the profile race is retried. */
const PROFILE_RACE_RETRIES = 2;
const PROFILE_RACE_DELAY_MS = 300;

/**
 * dsh rewrites the profile's root `cordis.yml` at every start by truncating it, so a dsh process
 * that reads it while another starts sees an empty file and stops with this error (ADR 28).
 */
export const isProfileRace = (stderr: string): boolean => stderr.includes("config file must be a top-level array");

let turn: Promise<void> = Promise.resolve();

/**
 * Waits for this plugin's earlier dsh starts to finish their startup, so that two never rewrite
 * and read the profile root at once. Returns the release, which the caller calls once its
 * process is ready or gone; the turn passes on by itself after a while regardless.
 */
export function startupTurn(): Promise<() => void> {
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const previous = turn;
  turn = previous.then(() => Promise.race([released, new Promise<void>((resolve) => setTimeout(resolve, TURN_HOLD_MS).unref?.())]));
  return previous.then(() => release);
}

/** dsh's arguments for a launch, after the Node.js executable. */
export const launchArguments = ({ entry, profile = PROFILE_NAME, patches = [] }: HarnessLaunch): string[] => [
  entry,
  "--profile",
  profile,
  ...patches.flatMap((patch) => ["--patch", patch]),
];

/** One dsh process running the Harness Profile, speaking the harness protocol over stdio. */
export class HarnessProcess {
  private readonly listeners = new Set<(message: HarnessMessage) => void>();
  private readonly exitListeners = new Set<(exit: HarnessExit) => void>();
  private child: ChildProcessWithoutNullStreams | undefined;
  private stderrTail = "";
  private attemptStderr = "";
  private exited: HarnessExit | undefined;
  private cancelled = false;
  private readySettled = false;
  private attempts = 0;
  private pending: HostMessage[] = [];
  private settleExit!: (exit: HarnessExit) => void;
  readonly ready: Promise<ReadyMessage>;

  private constructor(
    private readonly launch: HarnessLaunch,
    private readonly options: SpawnHarnessOptions,
  ) {
    const exited = new Promise<HarnessExit>((resolve) => {
      this.settleExit = resolve;
    });
    void exited.then((exit) => {
      this.exited = exit;
      for (const listener of this.exitListeners) listener(exit);
    });
    this.ready = new Promise<ReadyMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new HarnessError("HARNESS_START_TIMEOUT", "dsh did not start the paseo-harness profile in time"));
        void this.kill();
      }, options.readyTimeoutMs ?? 60_000);
      const stop = this.onMessage((message) => {
        if (message.type !== "ready") return;
        clearTimeout(timer);
        stop();
        if (message.protocol !== HARNESS_PROTOCOL_VERSION) {
          reject(
            new HarnessError(
              "HARNESS_PROTOCOL_MISMATCH",
              `The installed Bundle speaks protocol ${message.protocol}, but this Provider Plugin speaks ${HARNESS_PROTOCOL_VERSION}. Update the runtime from the plugin settings.`,
            ),
          );
          void this.kill();
          return;
        }
        resolve(message);
      });
      void exited.then((exit) => {
        clearTimeout(timer);
        reject(new HarnessError("HARNESS_EXITED", describeExit(exit)));
      });
    });
    void this.ready.then(
      () => (this.readySettled = true),
      () => (this.readySettled = true),
    );
    // Callers that only care about events must not see an unhandled rejection.
    this.ready.catch(() => {});
    void this.start();
  }

  static spawn(launch: HarnessLaunch, options: SpawnHarnessOptions): HarnessProcess {
    return new HarnessProcess(launch, options);
  }

  /** Starts dsh once this plugin's earlier starts are done, and again if it lost the profile race. */
  private async start(): Promise<void> {
    const release = await startupTurn();
    if (this.cancelled) {
      release();
      this.settleExit({ code: null, signal: null, stderr: this.stderrTail });
      return;
    }
    this.attempts++;
    this.attemptStderr = "";
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(this.options.env)) if (value !== undefined) env[key] = value;
    env.DSH_HOME = this.launch.home;
    env[HARNESS_ENV.protocol] = String(HARNESS_PROTOCOL_VERSION);
    env[HARNESS_ENV.role] = this.options.role;
    const child = spawnProcess(this.launch.node, launchArguments(this.launch), {
      cwd: this.options.cwd,
      env,
      stdio: "pipe",
      windowsHide: true,
      ...(this.options.wrap ? { wrap: this.options.wrap } : {}),
    });
    this.child = child;
    const decoder = createLineDecoder<HarnessMessage>({
      onMessage: (message) => {
        if (message.type === "ready") release();
        for (const listener of this.listeners) listener(message);
      },
      onInvalid: (line) => this.appendStderr(`[stdout] ${line}\n`),
    });
    child.stdout.on("data", (chunk: Buffer) => decoder.push(chunk));
    child.stdout.on("end", () => decoder.end());
    child.stderr.on("data", (chunk: Buffer) => this.appendStderr(chunk.toString("utf8")));
    child.stdin.on("error", () => {});
    for (const message of this.pending.splice(0)) child.stdin.write(encodeMessage(message));
    const exit = await new Promise<HarnessExit>((resolve) => {
      child.once("error", (error) => resolve({ code: null, signal: null, error, stderr: this.stderrTail }));
      child.once("close", (code, signal) => resolve({ code, signal, stderr: this.stderrTail }));
    });
    release();
    if (!this.readySettled && !this.cancelled && this.attempts <= PROFILE_RACE_RETRIES && isProfileRace(this.attemptStderr)) {
      // Another dsh rewrote the profile root while this one read it; nothing was exchanged yet.
      this.appendStderr("[paseo-harness] dsh read the profile while another dsh rewrote it; starting it again\n");
      await new Promise((resolve) => setTimeout(resolve, PROFILE_RACE_DELAY_MS * this.attempts));
      void this.start();
      return;
    }
    this.settleExit(exit);
  }

  get pid(): number | undefined {
    return this.child?.pid;
  }

  get alive(): boolean {
    return this.exited === undefined;
  }

  send(message: HostMessage): void {
    if (!this.alive) return;
    if (this.child === undefined) {
      this.pending.push(message);
      return;
    }
    if (this.child.stdin.destroyed) return;
    this.child.stdin.write(encodeMessage(message));
  }

  onMessage(listener: (message: HarnessMessage) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onExit(listener: (exit: HarnessExit) => void): () => void {
    if (this.exited !== undefined) {
      listener(this.exited);
      return () => {};
    }
    this.exitListeners.add(listener);
    return () => this.exitListeners.delete(listener);
  }

  /** Ends stdin so the harness can shut down, then stops it if it does not exit in time. */
  async close(graceMs = 5_000): Promise<void> {
    if (!this.alive) return;
    if (this.child === undefined) {
      this.cancelled = true;
      return;
    }
    this.cancelled = true;
    this.child.stdin.end();
    const exited = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), graceMs);
      this.onExit(() => {
        clearTimeout(timer);
        resolve(true);
      });
    });
    if (!exited) await this.kill();
  }

  async kill(): Promise<void> {
    if (!this.alive) return;
    this.cancelled = true;
    if (this.child === undefined) return;
    await terminateProcess(this.child).catch(() => {});
  }

  stderr(): string {
    return this.stderrTail;
  }

  private appendStderr(text: string): void {
    this.stderrTail = (this.stderrTail + text).slice(-STDERR_TAIL);
    this.attemptStderr = (this.attemptStderr + text).slice(-STDERR_TAIL);
  }
}

export interface HarnessExit {
  code: number | null;
  signal: NodeJS.Signals | null;
  error?: Error;
  stderr: string;
}

export function describeExit(exit: HarnessExit): string {
  const how = exit.error
    ? `could not start: ${exit.error.message}`
    : exit.signal
      ? `was stopped by ${exit.signal}`
      : `exited with code ${exit.code}`;
  const tail = exit.stderr.trim().split("\n").slice(-12).join("\n");
  return tail ? `dsh ${how}:\n${tail}` : `dsh ${how}`;
}
