// What the end-to-end tests share: the dsh to run, and a driver for one harness session.
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ProviderEvent, ProviderInput } from "@getpaseo/plugin/server/provider";
import type { HarnessSessionContext, HarnessState } from "../../provider/server/protocol.js";
import type { HarnessProcess } from "../../provider/server/harness-process.js";

const MISE = join(process.env.HOME ?? "", ".local", "share", "mise", "installs");
export const node = process.env.PASEO_HARNESS_NODE ?? join(MISE, "node", "24.22.3", "bin", "node");
export const entry =
  process.env.PASEO_HARNESS_DSH ??
  join(MISE, "npm-deepseek-ai-dsh", "0.4.0-rc.2", "lib", "node_modules", "@deepseek-ai", "dsh", "lib", "bin.js");
export const available = existsSync(node) && existsSync(entry);

export const CONTEXT: HarnessSessionContext = {
  capabilities: ["prompt.message", "prompt.command", "prompt.steer", "session.configure", "session.persistence", "session.metrics", "permission", "permission.tool_policy"],
  depth: 0,
  limits: { maxDepth: 1, maxActiveChildren: 8 },
};

/** Writes the DeepSeek key into dsh's credential file, as the Models tab's Apply does. */
export const writeDeepSeekKey = (home: string, key = "mock-key") =>
  writeFile(join(home, ".credentials.yaml"), `version: 1\nrefs:\n  DEEPSEEK_API_KEY: ${key}\n`, { mode: 0o600 });

export class Session {
  readonly events: ProviderEvent[] = [];
  readonly states: Array<Partial<HarnessState>> = [];
  readonly usageTargets: Array<string | null> = [];
  private readonly queries = new Map<string, (result: { ok: boolean; value?: any; error?: { message: string } }) => void>();
  private queryCount = 0;
  readonly rpcs: Array<{ id: string; call: { method: string; params: unknown } }> = [];
  onRpc: (call: { method: string; params: unknown }) => unknown = () => {
    throw new Error("no rpc handler");
  };
  private readonly waiters: Array<{ match: (e: ProviderEvent) => boolean; resolve: (e: ProviderEvent) => void }> = [];

  constructor(readonly process: HarnessProcess) {
    process.onMessage((message) => {
      if (message.type === "rpc") {
        this.rpcs.push(message);
        let result: { ok: true; value: unknown } | { ok: false; error: { message: string } };
        try {
          result = { ok: true, value: this.onRpc(message.call) };
        } catch (error) {
          result = { ok: false, error: { message: (error as Error).message } };
        }
        process.send({ type: "rpc.result", id: message.id, result });
        return;
      }
      if (message.type === "state") {
        this.states.push(message.state);
        return;
      }
      if (message.type === "usage.target") {
        this.usageTargets.push(message.provider);
        return;
      }
      if (message.type === "query.result") {
        this.queries.get(message.id)?.(message.result as never);
        this.queries.delete(message.id);
        return;
      }
      if (message.type !== "event") return;
      this.events.push(message.event);
      for (const waiter of [...this.waiters])
        if (waiter.match(message.event)) {
          this.waiters.splice(this.waiters.indexOf(waiter), 1);
          waiter.resolve(message.event);
        }
    });
  }

  /** Asks the session a plugin UI question, as the Provider Plugin's RPC handlers do. */
  query(method: string, params: unknown): Promise<{ ok: boolean; value?: any; error?: { message: string } }> {
    const id = `q${++this.queryCount}`;
    return new Promise((resolve) => {
      this.queries.set(id, resolve);
      this.process.send({ type: "query", id, query: { method, params } as never });
    });
  }

  /** Waits until the session reports a state that matches. */
  async state(match: (state: Partial<HarnessState>) => boolean, timeoutMs = 30_000): Promise<Partial<HarnessState>> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = [...this.states].reverse().find(match);
      if (found) return found;
      if (Date.now() > deadline) throw new Error(`timed out waiting for a state: ${JSON.stringify(this.states).slice(-2000)}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  send(input: ProviderInput, context?: HarnessSessionContext): void {
    this.process.send({ type: "input", input, ...(context ? { context } : {}) });
  }

  next<T extends ProviderEvent["type"]>(type: T, match: (e: Extract<ProviderEvent, { type: T }>) => boolean = () => true, timeoutMs = 30_000) {
    const found = this.events.find((e) => e.type === type && match(e as Extract<ProviderEvent, { type: T }>));
    if (found) return Promise.resolve(found as Extract<ProviderEvent, { type: T }>);
    return new Promise<Extract<ProviderEvent, { type: T }>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out waiting for ${type}\nevents: ${JSON.stringify(this.events).slice(0, 3000)}\nstderr: ${this.process.stderr()}`)), timeoutMs);
      this.waiters.push({
        match: (e) => e.type === type && match(e as Extract<ProviderEvent, { type: T }>),
        resolve: (e) => {
          clearTimeout(timer);
          resolve(e as Extract<ProviderEvent, { type: T }>);
        },
      });
    });
  }
}
