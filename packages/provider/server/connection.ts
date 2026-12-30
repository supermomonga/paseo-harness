import { homedir } from "node:os";
import {
  negotiateProviderCapabilities,
  PROVIDER_PROTOCOL_VERSION,
  type ProviderConnection,
  type ProviderConnectRequest,
  type ProviderEvent,
  type ProviderInput,
  type ProviderMcpServerConfig,
} from "@getpaseo/plugin/server/provider";
import {
  CHILD_LABELS,
  DEFAULT_CHILD_LIMITS,
  type ChildLimits,
  type ChildSettledNotice,
  type HarnessMessage,
  type HarnessQueries,
  type HarnessQueryCall,
  type HarnessQueryMethod,
  type HarnessRpcCall,
  type HarnessRpcResult,
  type HarnessSessionContext,
} from "./protocol.js";
import { randomUUID } from "node:crypto";
import type { AgentStateStore } from "./agent-state.js";
import type { QuotaStore } from "./quota.js";
import type { RouterHub } from "./router.js";
import type { UsageTargets } from "./usage-target.js";
import type { ChildAgents, ChildParent } from "./children.js";
import { errorMessage, HarnessError } from "./errors.js";
import { describeExit, HarnessProcess, type HarnessLaunch } from "./harness-process.js";
import type { PaseoApiHolder } from "./paseo-api.js";
import type { MemoryProjectDirectory } from "./memory.js";
import type { ProfileLaunch } from "./profiles/service.js";

/** What the Bundle implements. Paseo offers a subset; the negotiated set reaches the Bundle. */
export const SUPPORTED_CAPABILITIES = [
  "prompt.message",
  "prompt.command",
  "prompt.image",
  "prompt.output_schema",
  "prompt.steer",
  "session.archive",
  "session.unarchive",
  "session.can_stop_runtime",
  "session.configure",
  "session.launch_wrap",
  "session.metrics",
  "session.persistence",
  "session.revert.conversation",
  "permission",
  "permission.tool_policy",
  "request.cancel",
] as const;

export interface ConnectionDependencies {
  /** Where sessions report their goal and jobs for the plugin's UI. */
  readonly states?: AgentStateStore;
  /** Where sessions report the subscription usage they read after a response (ADR 18). */
  readonly quotas?: QuotaStore;
  /** Where Model Routers share what they learn about their Routes (ADR 35). */
  readonly router?: RouterHub;
  /** The model provider each running session's current model or active Router Route uses (ADR 52). */
  readonly usageTargets?: UsageTargets;
  /** The project key each session reported for the Memory panel. */
  readonly memory?: MemoryProjectDirectory;
  /** Finds the Managed Runtime or its override, for Global's dsh profile; throws a HarnessError when there is none. */
  resolveLaunch(): Promise<HarnessLaunch>;
  /** Prepares the Harness profile an agent's provider options name (ADR 65). */
  openProfile(options: Readonly<Record<string, unknown>> | undefined): Promise<ProfileLaunch>;
  /** Marks a Harness profile as in use by a session, until the returned function is called. */
  holdProfile(id: string): () => void;
  readonly api: PaseoApiHolder;
  readonly children: ChildAgents;
  readonly limits?: ChildLimits;
  log(level: "info" | "warn" | "error", message: string): void;
}

type Emit = (event: ProviderEvent) => void;

/** One Paseo session and the dsh process that runs it. */
class SessionRuntime {
  closing = false;
  defaults: ChildParent["defaults"] = {};
  private readonly queries = new Map<string, { resolve(value: unknown): void; reject(error: Error): void }>();

  constructor(
    readonly sessionId: string,
    readonly process: HarnessProcess,
    readonly context: HarnessSessionContext,
    readonly cwd: string,
    readonly paseoMcp: ProviderMcpServerConfig | undefined,
  ) {}

  parent(): ChildParent {
    return { context: this.context, cwd: this.cwd, defaults: this.defaults, paseoMcp: this.paseoMcp };
  }

  /** Asks the harness something only the running dsh session knows, for the plugin's UI. */
  query<M extends HarnessQueryMethod>(method: M, params: HarnessQueries[M]["params"], timeoutMs = 60_000): Promise<HarnessQueries[M]["result"]> {
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.queries.delete(id);
        reject(new HarnessError("QUERY_TIMEOUT", "The paseo-harness session did not answer in time"));
      }, timeoutMs);
      this.queries.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value as HarnessQueries[M]["result"]);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      this.process.send({ type: "query", id, query: { method, params } as HarnessQueryCall });
    });
  }

  settleQuery(id: string, result: HarnessRpcResult): void {
    const waiter = this.queries.get(id);
    if (waiter === undefined) return;
    this.queries.delete(id);
    if (result.ok) waiter.resolve(result.value);
    else waiter.reject(new HarnessError(result.error.code ?? "QUERY_FAILED", result.error.message));
  }

  failQueries(): void {
    for (const waiter of this.queries.values()) waiter.reject(new HarnessError("HARNESS_EXITED", "The paseo-harness session ended"));
    this.queries.clear();
  }
}

/** Sessions by Paseo agent, so a child's completion reaches its parent's session. */
export class SessionDirectory {
  private readonly byAgent = new Map<string, Set<SessionRuntime>>();

  add(session: SessionRuntime): void {
    const agentId = session.context.agentId;
    if (agentId === undefined) return;
    let set = this.byAgent.get(agentId);
    if (set === undefined) this.byAgent.set(agentId, (set = new Set()));
    set.add(session);
  }

  remove(session: SessionRuntime): void {
    const agentId = session.context.agentId;
    if (agentId === undefined) return;
    this.byAgent.get(agentId)?.delete(session);
  }

  /** The running session of a Paseo agent, for the plugin's UI. */
  live(agentId: string): SessionRuntime {
    for (const session of this.byAgent.get(agentId) ?? []) if (session.process.alive && !session.closing) return session;
    throw new HarnessError("SESSION_NOT_RUNNING", "This agent has no running paseo-harness session. Send it a message to start one.");
  }

  deliver(agentId: string, notice: ChildSettledNotice): boolean {
    let delivered = false;
    for (const session of this.byAgent.get(agentId) ?? [])
      if (session.process.alive && !session.closing) {
        session.process.send({ type: "child.settled", notice });
        delivered = true;
      }
    return delivered;
  }
}

export async function connectHarness(
  request: ProviderConnectRequest,
  dependencies: ConnectionDependencies,
  directory: SessionDirectory,
): Promise<ProviderConnection> {
  if (!request.versions.includes(PROVIDER_PROTOCOL_VERSION))
    throw new HarnessError("PROVIDER_PROTOCOL", `Paseo does not offer provider protocol ${PROVIDER_PROTOCOL_VERSION}`);
  const capabilities = negotiateProviderCapabilities(request.capabilities, SUPPORTED_CAPABILITIES);
  const listeners = new Set<(event: ProviderEvent) => void>();
  const emit: Emit = (event) => {
    for (const listener of listeners) listener(event);
  };
  const sessions = new Map<string, SessionRuntime>();
  const catalogs = new Map<string, HarnessProcess>();
  const limits = dependencies.limits ?? DEFAULT_CHILD_LIMITS;
  const baseEnv = (): Record<string, string | undefined> => ({ ...process.env, ...(request.launch?.env ?? {}) });

  const contextFor = async (agentId: string | undefined): Promise<HarnessSessionContext> => {
    const labels = agentId === undefined ? undefined : await dependencies.api.labels(agentId);
    const depth = Number(labels?.[CHILD_LABELS.depth] ?? "0");
    const childName = labels?.[CHILD_LABELS.name];
    return {
      capabilities,
      ...(agentId !== undefined ? { agentId } : {}),
      depth: Number.isSafeInteger(depth) && depth >= 0 ? depth : 0,
      ...(childName ? { childName } : {}),
      limits,
    };
  };

  const fail = (requestId: string, error: unknown) =>
    emit({
      type: "request.failed",
      requestId,
      error: {
        message: errorMessage(error),
        ...(error instanceof HarnessError ? { code: error.code } : {}),
      },
    });

  const answerRpc = async (session: SessionRuntime, id: string, call: HarnessRpcCall) => {
    let result: HarnessRpcResult;
    try {
      const parent = session.parent();
      const value = await (async () => {
        switch (call.method) {
          case "child.create":
            return dependencies.children.create(parent, call.params);
          case "child.send":
            return dependencies.children.send(parent, call.params.childId, call.params.message);
          case "child.interrupt":
            return dependencies.children.interrupt(parent, call.params.childId);
          case "child.list":
            return { children: await dependencies.children.list(parent, call.params.scope) };
          case "parent.send":
            return dependencies.children.sendToParent(parent, call.params.message);
        }
      })();
      result = { ok: true, value };
    } catch (error) {
      result = {
        ok: false,
        error: { message: errorMessage(error), ...(error instanceof HarnessError ? { code: error.code } : {}) },
      };
    }
    session.process.send({ type: "rpc.result", id, result });
  };

  const openSession = async (input: Extract<ProviderInput, { type: "session.open" }>) => {
    const agentId = input.config.env.PASEO_AGENT_ID || undefined;
    let opened: ProfileLaunch;
    try {
      opened = await dependencies.openProfile(input.config.providerOptions);
    } catch (error) {
      fail(input.requestId, error);
      return;
    }
    const context: HarnessSessionContext = { ...(await contextFor(agentId)), profile: opened.profile };
    const releaseProfile = dependencies.holdProfile(opened.profile.id);
    const harness = HarnessProcess.spawn(opened.launch, {
      role: "session",
      cwd: input.config.cwd,
      env: { ...baseEnv(), ...opened.env, ...input.config.env },
      ...(input.config.wrap ? { wrap: input.config.wrap } : {}),
    });
    const session = new SessionRuntime(
      input.sessionId,
      harness,
      context,
      input.config.cwd,
      input.config.mcpServers.paseo,
    );
    sessions.set(input.sessionId, session);
    directory.add(session);
    harness.onMessage((message: HarnessMessage) => {
      switch (message.type) {
        case "event":
          if (message.event.type === "session.config") {
            const { model, mode, thinkingOption } = message.event.config;
            session.defaults = {
              ...(model ? { model } : {}),
              ...(mode ? { mode } : {}),
              ...(thinkingOption ? { thinkingOption } : {}),
            };
          }
          emit(message.event);
          return;
        case "rpc":
          void answerRpc(session, message.id, message.call);
          return;
        case "log":
          dependencies.log(message.level === "debug" ? "info" : message.level, `[session ${input.sessionId}] ${message.message}`);
          return;
        case "ready":
          return;
        case "state":
          if (agentId !== undefined) {
            if (message.state.memory?.projectKey !== undefined) dependencies.memory?.remember(agentId, message.state.memory.projectKey);
            dependencies.states?.update(agentId, message.state);
          }
          return;
        case "quota":
          dependencies.quotas?.update(message.reading);
          return;
        case "usage.target":
          if (agentId !== undefined) dependencies.usageTargets?.set(agentId, input.sessionId, message.provider);
          return;
        case "router.block":
          dependencies.router?.block(message.block);
          return;
        case "query.result":
          session.settleQuery(message.id, message.result);
          return;
        case "admin.result":
          return;
      }
    });
    let detachRouter: (() => void) | undefined;
    harness.onExit((exit) => {
      releaseProfile();
      sessions.delete(input.sessionId);
      directory.remove(session);
      dependencies.usageTargets?.forget(agentId, input.sessionId);
      detachRouter?.();
      session.failQueries();
      if (agentId !== undefined) dependencies.states?.offline(agentId);
      if (session.closing) return;
      const error = { message: describeExit(exit), code: "HARNESS_EXITED" };
      emit({ type: "session.runtime_failed", sessionId: input.sessionId, error });
    });
    try {
      await harness.ready;
    } catch (error) {
      sessions.delete(input.sessionId);
      directory.remove(session);
      dependencies.usageTargets?.forget(agentId, input.sessionId);
      session.closing = true;
      fail(input.requestId, error);
      return;
    }
    if (harness.alive)
      detachRouter = dependencies.router?.attach({ send: (message) => harness.send(message), model: () => session.defaults.model });
    harness.send({ type: "input", input, context });
  };

  const runCatalog = async (input: Extract<ProviderInput, { type: "catalog" }>) => {
    let launch: HarnessLaunch;
    try {
      launch = await dependencies.resolveLaunch();
    } catch (error) {
      fail(input.requestId, error);
      return;
    }
    const harness = HarnessProcess.spawn(launch, { role: "catalog", cwd: input.cwd ?? homedir(), env: baseEnv() });
    catalogs.set(input.requestId, harness);
    const done = new Promise<void>((resolve) => {
      harness.onMessage((message) => {
        if (message.type !== "event") return;
        const event = message.event;
        if ((event.type === "catalog" || event.type === "request.failed") && event.requestId === input.requestId) {
          emit(event);
          resolve();
        }
      });
      harness.onExit((exit) => {
        if (catalogs.has(input.requestId)) fail(input.requestId, new HarnessError("HARNESS_EXITED", describeExit(exit)));
        resolve();
      });
    });
    try {
      await harness.ready;
      harness.send({ type: "input", input, context: await contextFor(undefined) });
      await done;
    } catch (error) {
      if (catalogs.has(input.requestId)) fail(input.requestId, error);
    } finally {
      catalogs.delete(input.requestId);
      await harness.close(2_000);
    }
  };

  const forward = (sessionId: string, input: ProviderInput, requestId?: string) => {
    const session = sessions.get(sessionId);
    if (session === undefined || !session.process.alive) {
      if (requestId !== undefined) fail(requestId, new HarnessError("SESSION_NOT_FOUND", "The session is not running"));
      return undefined;
    }
    session.process.send({ type: "input", input });
    return session;
  };

  const closeSession = async (input: Extract<ProviderInput, { type: "session.close" }>) => {
    const session = sessions.get(input.sessionId);
    if (session === undefined) {
      emit({ type: "request.completed", requestId: input.requestId });
      return;
    }
    session.closing = true;
    let reported = false;
    const completed = new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 10_000);
      session.process.onMessage((message) => {
        if (message.type === "event" && message.event.type === "request.completed" && message.event.requestId === input.requestId) {
          reported = true;
          clearTimeout(timer);
          resolve();
        }
      });
      session.process.onExit(() => {
        clearTimeout(timer);
        resolve();
      });
    });
    session.process.send({ type: "input", input });
    await completed;
    await session.process.close();
    sessions.delete(input.sessionId);
    directory.remove(session);
    dependencies.usageTargets?.forget(session.context.agentId, input.sessionId);
    // The Bundle reports completion itself; report it when the process ended first.
    if (!reported) emit({ type: "request.completed", requestId: input.requestId });
  };

  return {
    version: PROVIDER_PROTOCOL_VERSION,
    capabilities,
    async send(input) {
      switch (input.type) {
        case "catalog":
          void runCatalog(input);
          return;
        case "sessions":
          emit({ type: "sessions", requestId: input.requestId, sessions: [] });
          return;
        case "session.open":
          void openSession(input);
          return;
        case "session.close":
          void closeSession(input);
          return;
        case "session.archive":
        case "session.unarchive":
          // dsh keeps no archive state of its own; Paseo owns the archived flag.
          emit({ type: "request.completed", requestId: input.requestId });
          return;
        case "session.can_stop_runtime": {
          const session = sessions.get(input.sessionId);
          if (dependencies.children.hasRunningChildren(session?.context.agentId)) {
            emit({ type: "session.can_stop_runtime", requestId: input.requestId, sessionId: input.sessionId, canStop: false });
            return;
          }
          forward(input.sessionId, input, input.requestId);
          return;
        }
        case "request.cancel": {
          const catalog = catalogs.get(input.requestId);
          if (catalog !== undefined) {
            catalogs.delete(input.requestId);
            void catalog.kill();
          }
          return;
        }
        case "session.prompt":
        case "session.permission":
          forward(input.sessionId, input);
          return;
        case "session.interrupt":
        case "session.configure":
        case "session.revert":
          forward(input.sessionId, input, input.requestId);
          return;
      }
    },
    onEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async close() {
      const closing = [...sessions.values()].map(async (session) => {
        session.closing = true;
        directory.remove(session);
        dependencies.usageTargets?.forget(session.context.agentId, session.sessionId);
        await session.process.close(3_000);
      });
      const catalogsClosing = [...catalogs.values()].map((catalog) => catalog.kill());
      sessions.clear();
      catalogs.clear();
      await Promise.allSettled([...closing, ...catalogsClosing]);
      listeners.clear();
    },
  };
}
