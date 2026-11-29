import { randomUUID } from "node:crypto";
import type { ProviderEvent } from "@getpaseo/plugin/server/provider";
import {
  createLineDecoder,
  encodeMessage,
  type HarnessMessage,
  type HarnessRpcMethod,
  type HarnessRpcMethods,
  type HostMessage,
} from "@supermomonga/paseo-harness-protocol";

/** An error the host reported for a request, carried back to the calling tool. */
export class HostRequestError extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
    this.name = "HostRequestError";
  }
}

/** The paseo-harness protocol over this process's stdin and stdout. */
export class HostChannel {
  private readonly pending = new Map<string, { resolve(value: unknown): void; reject(error: Error): void }>();
  private readonly listeners = new Set<(message: HostMessage) => void>();
  private closed = false;

  constructor(
    private readonly input: NodeJS.ReadableStream = process.stdin,
    private readonly output: NodeJS.WritableStream = process.stdout,
  ) {
    const decoder = createLineDecoder<HostMessage>({
      onMessage: (message) => this.receive(message),
      onInvalid: (line) => this.log("warn", `ignored a malformed host message: ${line.slice(0, 200)}`),
    });
    input.on("data", (chunk: Buffer | string) => decoder.push(chunk));
    input.on("end", () => {
      decoder.end();
      this.closed = true;
      for (const { reject } of this.pending.values()) reject(new HostRequestError("The Paseo plugin closed the connection"));
      this.pending.clear();
    });
  }

  onMessage(listener: (message: HostMessage) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  send(message: HarnessMessage): void {
    if (this.closed) return;
    this.output.write(encodeMessage(message));
  }

  emit(event: ProviderEvent): void {
    this.send({ type: "event", event });
  }

  log(level: "debug" | "info" | "warn" | "error", message: string): void {
    this.send({ type: "log", level, message });
  }

  /** Asks the host to do something only Paseo can do, such as creating a child agent. */
  request<M extends HarnessRpcMethod>(method: M, params: HarnessRpcMethods[M]["params"]): Promise<HarnessRpcMethods[M]["result"]> {
    if (this.closed) return Promise.reject(new HostRequestError("The Paseo plugin closed the connection"));
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      this.send({ type: "rpc", id, call: { method, params } as HarnessMessage & never });
    });
  }

  private receive(message: HostMessage): void {
    if (message.type === "rpc.result") {
      const waiter = this.pending.get(message.id);
      if (waiter === undefined) return;
      this.pending.delete(message.id);
      if (message.result.ok) waiter.resolve(message.result.value);
      else waiter.reject(new HostRequestError(message.result.error.message, message.result.error.code));
      return;
    }
    for (const listener of this.listeners) listener(message);
  }
}
