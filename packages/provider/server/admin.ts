import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import type { AdminAction, AdminResults } from "./protocol.js";
import { HarnessError } from "./errors.js";
import { HarnessProcess, type HarnessLaunch } from "./harness-process.js";
import { resolveRuntime } from "./runtime/resolve.js";

const ADMIN_TIMEOUT_MS = 60_000;

/** A settings process, answering one action after another. */
export interface AdminProcess {
  run<K extends AdminAction["kind"]>(action: Extract<AdminAction, { kind: K }>, timeoutMs?: number): Promise<AdminResults[K]>;
}

export interface AdminOptions {
  /** What to start; Global's dsh profile when absent. */
  readonly launch?: HarnessLaunch;
  /** Ends the process, and with it the action it is running. */
  readonly signal?: AbortSignal;
}

/**
 * Runs settings or usage actions in one short-lived dsh process with the Harness Home, so keys are
 * read and written by dsh's own credential store (ADR 10) and never pass through the plugin.
 */
export async function withAdmin<T>(environment: NodeJS.ProcessEnv, task: (admin: AdminProcess) => Promise<T>, options: AdminOptions = {}): Promise<T> {
  const launch = options.launch ?? (await resolveRuntime(environment));
  options.signal?.throwIfAborted();
  const harness = HarnessProcess.spawn(launch, { role: "admin", cwd: homedir(), env: { ...environment, DSH_TELEMETRY_MODE: "DISABLED" } });
  const stop = () => void harness.kill();
  options.signal?.addEventListener("abort", stop, { once: true });
  try {
    await harness.ready;
    return await task({ run: (action, timeoutMs) => request(harness, action, timeoutMs) });
  } finally {
    options.signal?.removeEventListener("abort", stop);
    await harness.close(3_000);
  }
}

function request<K extends AdminAction["kind"]>(harness: HarnessProcess, action: Extract<AdminAction, { kind: K }>, timeoutMs = ADMIN_TIMEOUT_MS): Promise<AdminResults[K]> {
  const id = randomUUID();
  return new Promise<AdminResults[K]>((resolve, reject) => {
    const settle = (finish: () => void) => {
      clearTimeout(timer);
      stopMessages();
      stopExit();
      finish();
    };
    const timer = setTimeout(() => settle(() => reject(new HarnessError("ADMIN_TIMEOUT", "dsh did not answer the settings request in time"))), timeoutMs);
    const stopMessages = harness.onMessage((message) => {
      if (message.type !== "admin.result" || message.id !== id) return;
      const { result } = message;
      settle(() => (result.ok ? resolve(result.value as AdminResults[K]) : reject(new HarnessError(result.error.code ?? "ADMIN_FAILED", result.error.message))));
    });
    let stopExit = () => {};
    stopExit = harness.onExit(() => settle(() => reject(new HarnessError("HARNESS_EXITED", `dsh exited before answering:\n${harness.stderr().slice(-1000)}`))));
    harness.send({ type: "admin", id, action });
  });
}

/** Runs one action in Global's dsh profile. */
export const runAdminAction = <K extends AdminAction["kind"]>(action: Extract<AdminAction, { kind: K }>, environment: NodeJS.ProcessEnv = process.env): Promise<AdminResults[K]> =>
  withAdmin(environment, (admin) => admin.run<K>(action));
