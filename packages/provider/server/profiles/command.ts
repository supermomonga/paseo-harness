import { spawn } from "node:child_process";
import { HarnessError } from "../errors.js";

export interface CommandResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

const MAX_OUTPUT = 4 * 1024 * 1024;

/** Runs a program without a shell, and collects what it prints. */
export function runCommand(
  file: string,
  args: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number; signal?: AbortSignal | undefined },
): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd: options.cwd, env: options.env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, ...(options.signal ? { signal: options.signal } : {}) });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, options.timeoutMs);
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout = (stdout + chunk).slice(-MAX_OUTPUT)));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr = (stderr + chunk).slice(-MAX_OUTPUT)));
    child.once("error", (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(error.code === "ENOENT" ? new HarnessError("COMMAND_NOT_FOUND", `${file} is not installed on this computer, or not in Paseo's PATH.`) : error);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (timedOut) reject(new HarnessError("COMMAND_TIMEOUT", `${file} did not finish in ${Math.round(options.timeoutMs / 1000)} seconds.`));
      else resolve({ code, stdout, stderr });
    });
  });
}

/** The end of what a failed program printed, for a message. */
export const failureText = ({ stdout, stderr }: CommandResult): string => (stderr.trim() || stdout.trim()).slice(-1500);
