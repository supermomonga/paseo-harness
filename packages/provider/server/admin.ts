import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import type { AdminAction, AdminResults } from "@supermomonga/paseo-harness-protocol";
import { HarnessError } from "./errors.js";
import { HarnessProcess } from "./harness-process.js";
import { resolveRuntime } from "./runtime/resolve.js";

const ADMIN_TIMEOUT_MS = 60_000;

/**
 * Runs one settings or usage action in a short-lived dsh process with the Harness Home, so keys are
 * read and written by dsh's own credential store (ADR 10) and never pass through the plugin.
 */
export async function runAdminAction<K extends AdminAction["kind"]>(
  action: Extract<AdminAction, { kind: K }>,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<AdminResults[K]> {
  const runtime = await resolveRuntime(environment);
  const harness = HarnessProcess.spawn(runtime, { role: "admin", cwd: homedir(), env: { ...environment, DSH_TELEMETRY_MODE: "DISABLED" } });
  try {
    await harness.ready;
    const id = randomUUID();
    const result = await new Promise<AdminResults[K]>((resolve, reject) => {
      const timer = setTimeout(() => reject(new HarnessError("ADMIN_TIMEOUT", "dsh did not answer the settings request in time")), ADMIN_TIMEOUT_MS);
      harness.onMessage((message) => {
        if (message.type !== "admin.result" || message.id !== id) return;
        clearTimeout(timer);
        if (message.result.ok) resolve(message.result.value as AdminResults[K]);
        else reject(new HarnessError(message.result.error.code ?? "ADMIN_FAILED", message.result.error.message));
      });
      harness.onExit(() => {
        clearTimeout(timer);
        reject(new HarnessError("HARNESS_EXITED", `dsh exited before answering:\n${harness.stderr().slice(-1000)}`));
      });
      harness.send({ type: "admin", id, action });
    });
    return result;
  } finally {
    await harness.close(3_000);
  }
}
