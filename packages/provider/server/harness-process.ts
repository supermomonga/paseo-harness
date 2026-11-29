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
} from "@supermomonga/paseo-harness-protocol";
import { HarnessError } from "./errors.js";

/** What it takes to start the Harness Profile. */
export interface HarnessLaunch {
  /** The Node.js executable that runs dsh. */
  readonly node: string;
  /** dsh's entry script. */
  readonly entry: string;
  /** The Harness Home, passed to dsh as DSH_HOME. */
  readonly home: string;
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

/** One dsh process running the Harness Profile, speaking the harness protocol over stdio. */
export class HarnessProcess {
  private readonly listeners = new Set<(message: HarnessMessage) => void>();
  private readonly exitListeners = new Set<(exit: HarnessExit) => void>();
  private stderrTail = "";
  private exited: HarnessExit | undefined;
  readonly ready: Promise<ReadyMessage>;

  private constructor(private readonly child: ChildProcessWithoutNullStreams, readyTimeoutMs: number) {
    const decoder = createLineDecoder<HarnessMessage>({
      onMessage: (message) => {
        for (const listener of this.listeners) listener(message);
      },
      onInvalid: (line) => this.appendStderr(`[stdout] ${line}\n`),
    });
    child.stdout.on("data", (chunk: Buffer) => decoder.push(chunk));
    child.stdout.on("end", () => decoder.end());
    child.stderr.on("data", (chunk: Buffer) => this.appendStderr(chunk.toString("utf8")));
    child.stdin.on("error", () => {});
    const exited = new Promise<HarnessExit>((resolve) => {
      child.once("error", (error) => resolve({ code: null, signal: null, error, stderr: this.stderrTail }));
      child.once("close", (code, signal) => resolve({ code, signal, stderr: this.stderrTail }));
    });
    void exited.then((exit) => {
      this.exited = exit;
      for (const listener of this.exitListeners) listener(exit);
    });
    this.ready = new Promise<ReadyMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new HarnessError("HARNESS_START_TIMEOUT", "dsh did not start the paseo-harness profile in time"));
        void this.kill();
      }, readyTimeoutMs);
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
    // Callers that only care about events must not see an unhandled rejection.
    this.ready.catch(() => {});
  }

  static spawn(launch: HarnessLaunch, options: SpawnHarnessOptions): HarnessProcess {
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(options.env)) if (value !== undefined) env[key] = value;
    env.DSH_HOME = launch.home;
    env[HARNESS_ENV.protocol] = String(HARNESS_PROTOCOL_VERSION);
    env[HARNESS_ENV.role] = options.role;
    const child = spawnProcess(launch.node, [launch.entry, "--profile", PROFILE_NAME], {
      cwd: options.cwd,
      env,
      stdio: "pipe",
      windowsHide: true,
      ...(options.wrap ? { wrap: options.wrap } : {}),
    });
    return new HarnessProcess(child, options.readyTimeoutMs ?? 60_000);
  }

  get pid(): number | undefined {
    return this.child.pid;
  }

  get alive(): boolean {
    return this.exited === undefined;
  }

  send(message: HostMessage): void {
    if (!this.alive || this.child.stdin.destroyed) return;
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
    await terminateProcess(this.child).catch(() => {});
  }

  stderr(): string {
    return this.stderrTail;
  }

  private appendStderr(text: string): void {
    this.stderrTail = (this.stderrTail + text).slice(-STDERR_TAIL);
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
