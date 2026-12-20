import type { Context, Volatile } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/cordis-plugin-loader";
import type {} from "@deepseek-ai/dsh-session";
import type {} from "@deepseek-ai/dsh-token-meter";
import {
  contentHasImage,
  LlmAdapter,
  LlmError,
  resolveRetryPolicy,
  type GenerateOptions,
  type LlmFailure,
  type LlmModelInfo,
  type LlmResolvedModelInfo,
  type ReasoningEffortId,
  type RequestMessage,
  type ResolvedRetryPolicy,
  type StreamChunk,
} from "@deepseek-ai/dsh-llm";
import z from "@deepseek-ai/schemastery";
import {
  ROUTER_DEFAULT_THINKING,
  ROUTER_PROVIDER,
  type AgentRouterState,
  type QuotaReading,
  type RouteBlock,
  type RouterConfig,
  type RouterRoute,
  type RouterSharedState,
} from "../../provider/server/protocol.js";
import { effortFor, failureBlock, failureKind, mergeBlocks, readingBlock, routeAvailability, routeKey, waitText, type RouteFailure } from "../../provider/shared/router-rules.js";
import { fetchQuota, quotaSupported } from "./quota.js";

/**
 * Model Routers (ADR 35): named lists of Routes, served to dsh as the models of one provider route,
 * `router`. Each request goes to the first Route that can serve it. A Route whose quota or credit
 * is used up, or whose temporary failures outlast its own retry policy, is passed over until it
 * recovers, and every agent learns that through the Provider Plugin. When no Route can serve, the
 * request waits for the first to recover.
 */

export const name = "paseo-harness-router";
export const inject = ["llm", "credentials", "settings"];
export const ROUTER_SERVICE = "paseoHarnessRouter";
const DISPLAY_NAME = "Router";

declare module "@deepseek-ai/cordis" {
  interface Context {
    paseoHarnessRouter: RouterService;
  }
}

export interface Config {
  routers: Volatile<RouterConfig[]>;
}

const RouteSchema = z.object({
  provider: z.string().required(),
  model: z.string().required(),
  enabled: z.boolean().default(true),
  effort: z.string().default(ROUTER_DEFAULT_THINKING),
});

const RouterSchema = z.object({
  id: z.string().required(),
  name: z.string().required(),
  returnTo: z.union([z.const("request"), z.const("turn")]).default("request"),
  routes: z.array(RouteSchema).default([]),
  hideRoutes: z.boolean().default(false),
});

export const Config: z<Config> = z.object({
  routers: z.array(RouterSchema).default([]).volatile(),
}) as unknown as z<Config>;

/** pi-ai's reasoning levels, accepted for any Router so a level chosen earlier stays valid when its Routes change. */
const COMMON_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
const INFO_TTL_MS = 5 * 60_000;
const LABEL_TTL_MS = 60_000;
/** The longest single sleep while waiting; waking re-reads the blocks. */
const MAX_WAIT_STEP_MS = 30 * 60_000;
/** Marks the replay state a Router stores, naming the Route that answered. */
const REPLAY_MARK = "paseoRouter";

/** What a Router tells the session that uses it. */
export type RouterEvent =
  | { type: "served"; session: string; router: RouterConfig; route: RouterRoute; previous?: RouterRoute; waited: boolean; passed: Array<{ route: RouterRoute; reason: string }> }
  | { type: "waiting"; session: string; router: RouterConfig; until: number; passed: Array<{ route: RouterRoute; reason: string }> }
  | { type: "changed" };

interface Hooks {
  /** Shares a block with every agent, through the Provider Plugin. */
  block(block: RouteBlock): void;
  /** Hands a usage reading to the Provider Plugin. */
  reading(reading: QuotaReading): void;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

function failureOf(error: unknown): LlmFailure {
  if (error instanceof LlmError) return error.failure;
  const code = (error as { code?: unknown } | null)?.code;
  return { message: errorText(error), code: typeof code === "string" && code !== "" ? code : "UNKNOWN" };
}

const sleep = (ms: number, signal: AbortSignal | undefined, wake?: Promise<void>) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(done, Math.max(0, ms));
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
    void wake?.then(done);
  });

/** The delay before the next try of a temporary failure under a Route's retry policy, or undefined when its retries are spent. */
export function retryDelay(policy: ResolvedRetryPolicy, failure: RouteFailure, retry: number, random = Math.random): number | undefined {
  if (policy.mode === "normal" && (!policy.retryableCodes.includes(failure.code) || retry >= policy.maxRetries)) return undefined;
  const local = () => {
    const exponential = Math.min(policy.initialDelayMs * 2 ** Math.min(retry, 1024), policy.maxDelayMs);
    return Math.min(exponential * (1 - policy.jitterRatio + 2 * policy.jitterRatio * random()), policy.maxDelayMs);
  };
  const after = failure.providerRetryAfterMs;
  if (after !== undefined && after > 0) {
    if (after <= policy.maxDelayMs) return after;
    return policy.mode === "normal" ? undefined : local();
  }
  return local();
}

/** The replay state a Router stores: the Route that answered, and that Route's own state. */
export function wrapReplay(route: { provider: string; model: string }, envelope: { response: unknown; blocks?: readonly unknown[] } | undefined) {
  return {
    response: { [REPLAY_MARK]: { provider: route.provider, model: route.model }, ...(envelope ? { inner: envelope.response } : {}) },
    ...(envelope?.blocks ? { blocks: envelope.blocks } : {}),
  };
}

/**
 * The conversation as a Route receives it: each answer a Router stored names the Route that gave
 * it again, with that Route's replay state, so dsh hands the state back only to the adapter that
 * wrote it.
 */
export function unwrapMessages(messages: readonly RequestMessage[]): RequestMessage[] {
  return messages.map((message) => {
    if (message.role !== "assistant" || message.source.provider !== ROUTER_PROVIDER) return message;
    const state = message.source.replayState as { response?: Record<string, unknown>; blocks?: readonly unknown[] } | undefined;
    const served = state?.response?.[REPLAY_MARK] as { provider?: unknown; model?: unknown } | undefined;
    if (typeof served?.provider !== "string" || typeof served.model !== "string")
      return { ...message, source: { kind: "model" as const, provider: message.source.provider, model: message.source.model } };
    const inner = state!.response!.inner;
    const replayState = inner === undefined && state!.blocks === undefined ? undefined : { response: inner, ...(state!.blocks ? { blocks: state!.blocks } : {}) };
    return { ...message, source: { kind: "model" as const, provider: served.provider, model: served.model, ...(replayState ? { replayState } : {}) } };
  });
}

type Attempt = { kind: "served" } | { kind: "rested" } | { kind: "passed"; reason: string } | { kind: "failed"; chunk: StreamChunk };
type Once = { kind: "ok" } | { kind: "failure"; failure: LlmFailure; chunk: StreamChunk } | { kind: "broken"; chunk: StreamChunk };

/** Model Routers for this dsh process: the configuration, what every agent shares, and the adapter. */
export class RouterService {
  private override: RouterConfig[] | undefined;
  private host: RouterSharedState = { blocks: [], readings: [] };
  private localBlocks: RouteBlock[] = [];
  private readonly localReadings = new Map<string, QuotaReading>();
  private hooks: Hooks | undefined;
  private readonly listeners = new Set<(event: RouterEvent) => void>();
  /** The Route that served each session last, and the turn it served in. */
  private readonly lastServed = new Map<string, { router: string; key: string; turn: number }>();
  private readonly turns = new Map<string, number>();
  private readonly waiting = new Map<string, number>();
  private readonly infos = new Map<string, { at: number; info: Promise<LlmResolvedModelInfo | undefined> }>();
  private labelCache: { at: number; labels: Promise<Map<string, { label: string; providerName: string }>> } | undefined;
  private wake: { promise: Promise<void>; resolve: () => void };

  constructor(
    private readonly ctx: Context,
    private readonly config: Config,
  ) {
    this.wake = this.nextWake();
  }

  private nextWake() {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => (resolve = done));
    return { promise, resolve };
  }

  /** Something that decides availability changed: wake waiting requests and tell the sessions. */
  private changed(): void {
    const wake = this.wake;
    this.wake = this.nextWake();
    wake.resolve();
    this.emit({ type: "changed" });
  }

  connect(hooks: Hooks): void {
    this.hooks = hooks;
  }

  on(listener: (event: RouterEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: RouterEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (error) {
        this.ctx.logger.warn(`paseo-harness-router: a listener failed: ${errorText(error)}`);
      }
    }
  }

  // --- configuration and shared state -------------------------------------------------------

  routers(): RouterConfig[] {
    return this.override ?? ((this.config.routers.get() ?? []) as RouterConfig[]);
  }

  router(id: string): RouterConfig | undefined {
    return this.routers().find((router) => router.id === id);
  }

  /** The Routers the Model Router tab saved, which apply from the next request. */
  setRouters(routers: RouterConfig[]): void {
    this.override = routers;
    this.changed();
  }

  configChanged(): void {
    this.override = undefined;
    this.changed();
  }

  setShared(state: RouterSharedState): void {
    this.host = state;
    // What the host now knows no longer needs keeping here.
    this.localBlocks = mergeBlocks(this.localBlocks, [], Date.now()).filter((block) => !state.blocks.some((known) => known.at === block.at && known.provider === block.provider && known.model === block.model));
    for (const reading of state.readings) {
      const local = this.localReadings.get(reading.provider);
      if (local && Date.parse(local.observedAt) <= Date.parse(reading.observedAt)) this.localReadings.delete(reading.provider);
    }
    this.changed();
  }

  shared(now = Date.now()): RouterSharedState {
    const readings = new Map(this.host.readings.map((reading) => [reading.provider, reading]));
    for (const reading of this.localReadings.values()) {
      const known = readings.get(reading.provider);
      if (!known || Date.parse(known.observedAt) < Date.parse(reading.observedAt)) readings.set(reading.provider, reading);
    }
    return { blocks: mergeBlocks(this.host.blocks, this.localBlocks, now), readings: [...readings.values()] };
  }

  private rest(block: RouteBlock): void {
    this.localBlocks = mergeBlocks(this.localBlocks, [block], Date.now());
    this.hooks?.block(block);
    this.changed();
  }

  private remember(reading: QuotaReading): void {
    this.localReadings.set(reading.provider, reading);
    this.hooks?.reading(reading);
  }

  /** Reads a provider's usage now, when this harness can, and says until when it cannot serve the Route. */
  private async freshLimit(route: RouterRoute): Promise<number | undefined> {
    if (!quotaSupported(route.provider)) return undefined;
    try {
      const reading = await fetchQuota(this.ctx, route.provider);
      this.remember(reading);
      return readingBlock(reading, route.model, Date.now())?.until;
    } catch {
      return undefined;
    }
  }

  // --- Routes -------------------------------------------------------------------------------

  /** A Route's model facts, cached briefly; undefined when dsh cannot serve it. */
  routeInfo(route: { provider: string; model: string }): Promise<LlmResolvedModelInfo | undefined> {
    const key = routeKey(route);
    const cached = this.infos.get(key);
    if (cached && Date.now() - cached.at < INFO_TTL_MS) return cached.info;
    const info = this.ctx.llm.resolveModelInfo(route.provider, route.model, AbortSignal.timeout(8_000)).catch(() => undefined);
    this.infos.set(key, { at: Date.now(), info });
    void info.then((value) => {
      if (value === undefined) this.infos.delete(key);
    });
    return info;
  }

  /** Each Route's label as Paseo's model picker shows it, and its provider's name. */
  labels(): Promise<Map<string, { label: string; providerName: string }>> {
    if (this.labelCache && Date.now() - this.labelCache.at < LABEL_TTL_MS) return this.labelCache.labels;
    const labels = (async () => {
      const found = new Map<string, { label: string; providerName: string }>();
      for (const provider of this.ctx.llm.listProviders()) {
        if (provider.id === ROUTER_PROVIDER) continue;
        const models = await this.ctx.llm.listModels(provider.id).catch(() => [] as LlmModelInfo[]);
        for (const model of models) found.set(routeKey({ provider: provider.id, model: model.id }), { label: `${model.name} (${provider.name})`, providerName: provider.name });
      }
      return found;
    })();
    this.labelCache = { at: Date.now(), labels };
    return labels;
  }

  async label(route: { provider: string; model: string }): Promise<string> {
    return (await this.labels().catch(() => undefined))?.get(routeKey(route))?.label ?? routeKey(route);
  }

  private enabled(router: RouterConfig): RouterRoute[] {
    return router.routes.filter((route) => route.enabled);
  }

  /** The Route whose context window and image support a Router reports: its first switched-on one. */
  primary(router: RouterConfig): RouterRoute | undefined {
    return this.enabled(router)[0];
  }

  /** A Router's model facts: its first Route's, with every reasoning level its Routes take. */
  async resolve(id: string): Promise<LlmResolvedModelInfo> {
    const router = this.router(id);
    if (router === undefined) return { provider: ROUTER_PROVIDER, id, name: id };
    const routes = this.enabled(router);
    const infos = await Promise.all(routes.map((route) => this.routeInfo(route)));
    const first = infos[0];
    const efforts = new Map<string, string>();
    for (const info of infos) for (const effort of info?.reasoning?.efforts ?? []) if (!efforts.has(String(effort.id))) efforts.set(String(effort.id), effort.name);
    for (const level of COMMON_LEVELS) if (!efforts.has(level)) efforts.set(level, level.charAt(0).toUpperCase() + level.slice(1));
    return {
      provider: ROUTER_PROVIDER,
      id,
      name: router.name,
      ...(first?.context ? { context: { contextWindow: first.context.contextWindow } } : {}),
      ...(first?.inputModalities ? { inputModalities: [...first.inputModalities] } : {}),
      reasoning: { efforts: [...efforts].map(([effort, label]) => ({ id: effort as ReasoningEffortId, name: label })) },
    };
  }

  /** The thinking options Paseo shows for a Router: Router Default, then its first Route's levels. */
  async thinkingOptions(id: string): Promise<Array<{ id: string; label: string; description?: string; isDefault?: boolean }>> {
    const router = this.router(id);
    const primary = router ? this.primary(router) : undefined;
    const info = primary ? await this.routeInfo(primary) : undefined;
    return [
      { id: ROUTER_DEFAULT_THINKING, label: "Router Default", description: "Each Route uses the level set for it on the Model Router tab", isDefault: true },
      ...(info?.reasoning?.efforts ?? []).map((effort) => ({ id: String(effort.id), label: effort.name, ...(effort.description ? { description: effort.description } : {}) })),
    ];
  }

  /** The Router an agent uses, as its pill shows it. */
  async agentState(id: string, session: string | undefined): Promise<AgentRouterState | null> {
    const router = this.router(id);
    if (router === undefined) return null;
    const now = Date.now();
    const shared = this.shared(now);
    const labels = await this.labels().catch(() => new Map<string, { label: string; providerName: string }>());
    const served = session === undefined ? undefined : this.lastServed.get(session);
    const servedRoute = served?.router === id ? router.routes.find((route) => routeKey(route) === served.key) : undefined;
    const waitingUntil = session === undefined ? undefined : this.waiting.get(session);
    return {
      id: router.id,
      name: router.name,
      ...(servedRoute ? { serving: { provider: servedRoute.provider, model: servedRoute.model, label: labels.get(routeKey(servedRoute))?.label ?? routeKey(servedRoute) } } : {}),
      ...(waitingUntil !== undefined ? { waitingUntil } : {}),
      routes: router.routes.map((route) => {
        const label = labels.get(routeKey(route))?.label ?? routeKey(route);
        if (!route.enabled) return { provider: route.provider, model: route.model, label, enabled: false, status: "off" as const };
        if (!labels.has(routeKey(route))) return { provider: route.provider, model: route.model, label, enabled: true, status: "unusable" as const, reason: "dsh does not list this model" };
        const availability = routeAvailability(route, shared, now);
        return availability.ready
          ? { provider: route.provider, model: route.model, label, enabled: true, status: "ready" as const }
          : { provider: route.provider, model: route.model, label, enabled: true, status: "blocked" as const, until: availability.until!, reason: availability.reason! };
      }),
    };
  }

  /** The Route that answered a session last, for its turn details and usage readings. */
  served(session: string): { provider: string; model: string } | undefined {
    const served = this.lastServed.get(session);
    if (served === undefined) return undefined;
    const slash = served.key.indexOf("/");
    return { provider: served.key.slice(0, slash), model: served.key.slice(slash + 1) };
  }

  /**
   * The Route that currently serves a session, else the first Route that can serve next. The
   * Provider Plugin uses its provider for the context-window popup's usage (ADR 52).
   */
  activeRoute(routerId: string, session?: string): RouterRoute | undefined {
    const router = this.router(routerId);
    if (router === undefined) return undefined;
    const shared = this.shared();
    const now = Date.now();
    const served = session === undefined ? undefined : this.lastServed.get(session);
    const servedRoute =
      served?.router === routerId
        ? router.routes.find((candidate) => candidate.enabled && routeKey(candidate) === served.key)
        : undefined;
    if (servedRoute !== undefined && routeAvailability(servedRoute, shared, now).ready) return servedRoute;
    const enabled = this.enabled(router);
    return enabled.find((candidate) => routeAvailability(candidate, shared, now).ready) ?? servedRoute ?? enabled[0];
  }

  /** A new turn started in a session: a Router that goes back at the next turn starts from its top again. */
  turnStarted(session: string): void {
    this.turns.set(session, (this.turns.get(session) ?? 0) + 1);
  }

  forget(session: string): void {
    this.lastServed.delete(session);
    this.turns.delete(session);
    this.waiting.delete(session);
  }

  // --- requests -----------------------------------------------------------------------------

  private tokens(options: GenerateOptions): number {
    try {
      const sessions = this.ctx.get("sessions" as never) as { get(id: unknown): unknown } | undefined;
      const meter = this.ctx.get("tokenMeter" as never) as { measure(session: unknown): { totalTokens: number } } | undefined;
      const session = options.sessionId === undefined ? undefined : sessions?.get(options.sessionId);
      if (session !== undefined && meter !== undefined) return meter.measure(session).totalTokens;
    } catch {
      // Fall back to the size of the request.
    }
    return Math.ceil(JSON.stringify(options.messages).length / 4);
  }

  /** The order a request tries the Routes in: a Router that goes back at the next turn keeps to the Route this turn used. */
  private order(router: RouterConfig, session: string | undefined): RouterRoute[] {
    const routes = this.enabled(router);
    if (router.returnTo !== "turn" || session === undefined) return routes;
    const served = this.lastServed.get(session);
    if (served === undefined || served.router !== router.id || served.turn !== (this.turns.get(session) ?? 0)) return routes;
    const at = routes.findIndex((route) => routeKey(route) === served.key);
    return at <= 0 ? routes : [...routes.slice(at), ...routes.slice(0, at)];
  }

  async *stream(options: GenerateOptions): AsyncGenerator<StreamChunk> {
    const id = options.model;
    if (this.router(id) === undefined) throw new LlmError(`The Model Router "${id}" no longer exists. Choose another model.`, "UNKNOWN_MODEL");
    const session = options.sessionId === undefined ? undefined : String(options.sessionId);
    const requested = options.reasoningEffort === undefined ? undefined : String(options.reasoningEffort);
    const images = options.messages.some((message) => contentHasImage(message.content));
    let tokens: number | undefined;
    const size = () => (tokens ??= this.tokens(options));
    /** Routes this request cannot use at all, with why. */
    const passed = new Map<string, string>();
    /** Routes passed over on the way to the one that served, with why, for the session's notice. */
    let notes: Array<{ route: RouterRoute; reason: string }> = [];
    let waitedUntil: number | undefined;

    for (;;) {
      options.signal?.throwIfAborted();
      const router = this.router(id);
      if (router === undefined) throw new LlmError(`The Model Router "${id}" was deleted. Choose another model.`, "UNKNOWN_MODEL");
      const primary = this.primary(router);
      const now = Date.now();
      const shared = this.shared(now);
      notes = [];
      let chosen: RouterRoute | undefined;
      let earliest: number | undefined;
      for (const route of this.order(router, session)) {
        const key = routeKey(route);
        const known = passed.get(key);
        if (known !== undefined) {
          notes.push({ route, reason: known });
          continue;
        }
        const info = await this.routeInfo(route);
        let unfit: string | undefined;
        if (info === undefined) unfit = "dsh cannot serve this Route";
        else if (images && info.inputModalities !== undefined && !info.inputModalities.includes("image")) unfit = "it takes no images";
        else if (route !== primary && info.context !== undefined && size() >= info.context.contextWindow) unfit = "the conversation is longer than its context window";
        if (unfit !== undefined) {
          passed.set(key, unfit);
          notes.push({ route, reason: unfit });
          continue;
        }
        const availability = routeAvailability(route, shared, now);
        if (!availability.ready) {
          notes.push({ route, reason: `${availability.reason}, back in ${waitText(availability.until! - now)}` });
          if (earliest === undefined || availability.until! < earliest) earliest = availability.until!;
          continue;
        }
        chosen = route;
        break;
      }

      if (chosen === undefined) {
        if (earliest === undefined) {
          const reasons = notes.map((note) => `${routeKey(note.route)}: ${note.reason}`).join("; ");
          throw LlmError.fromFailure({
            message: `The Model Router "${router.name}" has no Route that can serve this request${reasons ? ` (${reasons})` : ""}.`,
            code: "ROUTER_UNAVAILABLE",
          });
        }
        if (session !== undefined && waitedUntil !== earliest) {
          this.waiting.set(session, earliest);
          this.emit({ type: "waiting", session, router, until: earliest, passed: notes });
        }
        waitedUntil = earliest;
        await sleep(Math.min(earliest - now, MAX_WAIT_STEP_MS), options.signal, this.wake.promise);
        continue;
      }

      // The session hears which Route serves as soon as it starts to answer, before the answer itself.
      const serving = chosen;
      const passedOver = notes.filter((note) => note.route !== serving);
      const announce = () => {
        if (session === undefined) return;
        const previous = this.lastServed.get(session);
        const previousRoute = previous?.router === router.id ? router.routes.find((route) => routeKey(route) === previous.key) : undefined;
        this.lastServed.set(session, { router: router.id, key: routeKey(serving), turn: this.turns.get(session) ?? 0 });
        const waited = this.waiting.delete(session);
        if (previousRoute === undefined || routeKey(previousRoute) !== routeKey(serving) || waited)
          this.emit({ type: "served", session, router, route: serving, ...(previousRoute ? { previous: previousRoute } : {}), waited, passed: passedOver });
      };
      const outcome = yield* this.attempt(router, chosen, chosen === primary, options, requested, announce);
      switch (outcome.kind) {
        case "served":
          return;
        case "failed":
          if (session !== undefined && this.waiting.delete(session)) this.emit({ type: "changed" });
          yield outcome.chunk;
          return;
        case "passed":
          passed.set(routeKey(chosen), outcome.reason);
          continue;
        case "rested":
          continue;
      }
    }
  }

  /** Tries one Route under its own retry policy. */
  private async *attempt(
    router: RouterConfig,
    route: RouterRoute,
    primary: boolean,
    options: GenerateOptions,
    requested: string | undefined,
    started: () => void,
  ): AsyncGenerator<StreamChunk, Attempt> {
    let policy: ResolvedRetryPolicy;
    try {
      policy = this.ctx.llm.providerRetryPolicy(route.provider);
    } catch {
      return { kind: "passed", reason: "dsh has no such provider" };
    }
    for (let retries = 0; ; retries++) {
      const once = yield* this.once(route, options, requested, started);
      if (once.kind === "ok") return { kind: "served" };
      if (once.kind === "broken") return { kind: "failed", chunk: once.chunk };
      const { failure } = once;
      const kind = failureKind(failure.code);
      switch (kind) {
        case "abort":
        case "fail":
          return { kind: "failed", chunk: once.chunk };
        case "unusable":
          return { kind: "passed", reason: failure.message };
        case "unfit":
          // The first Route's window is the one dsh compacts for, so its overflow goes to dsh.
          return primary ? { kind: "failed", chunk: once.chunk } : { kind: "passed", reason: "the conversation is longer than its context window" };
        case "quota": {
          const readingUntil = await this.freshLimit(route);
          this.rest(failureBlock(route, failure, "quota", Date.now(), readingUntil !== undefined ? { readingUntil } : {}));
          return { kind: "rested" };
        }
        case "transient": {
          // A provider whose usage can be read says whether a rate limit is its plan's limit.
          if (failure.code === "RATE_LIMIT") {
            const readingUntil = await this.freshLimit(route);
            if (readingUntil !== undefined) {
              this.rest(failureBlock(route, failure, "quota", Date.now(), { readingUntil }));
              return { kind: "rested" };
            }
          }
          const delay = retryDelay(policy, failure, retries);
          if (delay === undefined) {
            this.rest(failureBlock(route, failure, "transient", Date.now(), { retries }));
            return { kind: "rested" };
          }
          this.ctx.logger.info(`paseo-harness-router: ${router.id}: ${routeKey(route)} failed (${failure.code}); retry ${retries + 1} in ${Math.round(delay)} ms`);
          await sleep(delay, options.signal);
          if (options.signal?.aborted) return { kind: "failed", chunk: { type: "finish", reason: { kind: "aborted", failure: { message: "aborted", code: "ABORTED" } } } };
        }
      }
    }
  }

  /** One request to one Route. A failure before any content can move on; one after it cannot. */
  private async *once(route: RouterRoute, options: GenerateOptions, requested: string | undefined, onStart: () => void): AsyncGenerator<StreamChunk, Once> {
    const { provider: _provider, model: _model, reasoningEffort: _effort, temperature, maxTokens, stop, ...rest } = options;
    let prepared: Awaited<ReturnType<Context["llm"]["prepareCall"]>>;
    try {
      prepared = await this.ctx.llm.prepareCall(
        {
          provider: route.provider,
          model: route.model,
          ...(temperature !== undefined ? { temperature } : {}),
          ...(maxTokens !== undefined ? { maxTokens } : {}),
          ...(stop !== undefined ? { stop } : {}),
        },
        options.signal,
        (controls, model) => {
          const { reasoningEffort: _ignored, ...others } = controls;
          const effort = effortFor(route, requested, (model.reasoning?.efforts ?? []).map((entry) => String(entry.id)));
          return { ...others, ...(effort !== undefined ? { reasoningEffort: effort as ReasoningEffortId } : {}) };
        },
      );
    } catch (error) {
      const failure = failureOf(error);
      return { kind: "failure", failure, chunk: { type: "finish", reason: { kind: options.signal?.aborted ? "aborted" : "error", failure } } };
    }
    const request = { ...rest, messages: unwrapMessages(options.messages), ...prepared.config } as GenerateOptions;
    let started = false;
    const held: StreamChunk[] = [];
    for await (const chunk of prepared.stream(request)) {
      if (chunk.type === "finish") {
        const reason = chunk.reason;
        if (reason.kind === "error" || reason.kind === "aborted") {
          if (!started) return { kind: "failure", failure: reason.failure, chunk };
          return { kind: "broken", chunk };
        }
        if (!started) onStart();
        yield* held;
        yield { ...chunk, replayState: wrapReplay(route, chunk.replayState) };
        return { kind: "ok" };
      }
      // Usage alone is held back, so a failure right after it can still move on.
      if (chunk.type === "usage" && !started) {
        held.push(chunk);
        continue;
      }
      if (!started) {
        started = true;
        onStart();
        yield* held;
        held.length = 0;
      }
      yield chunk;
    }
    if (!started) onStart();
    yield* held;
    return { kind: "ok" };
  }
}

/** The adapter dsh calls for the `router` route; everything is the service's. */
class RouterAdapter extends LlmAdapter {
  constructor(private readonly service: RouterService) {
    super();
  }

  override providerInfo(provider: string) {
    return { id: provider, name: DISPLAY_NAME };
  }

  /** Retries happen inside, under each Route's own policy, so dsh does not retry the Router. */
  override providerRetryPolicy(): ResolvedRetryPolicy {
    return resolveRetryPolicy({ mode: "normal", maxRetries: 0 }, "paseo-harness-router: retryPolicy");
  }

  override async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return await Promise.all(
      this.service.routers().map(async (router): Promise<LlmModelInfo> => {
        const primary = this.service.primary(router);
        const info = primary ? await this.service.routeInfo(primary) : undefined;
        return { provider, id: router.id, name: router.name, ...(info?.inputModalities ? { inputModalities: [...info.inputModalities] } : {}) };
      }),
    );
  }

  override resolveModel(_provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return this.service.resolve(model);
  }

  override stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    return this.service.stream(options);
  }
}

export function apply(ctx: Context, config: Config): void {
  const service = new RouterService(ctx, config);
  ctx.provide(ROUTER_SERVICE, service);
  // This process saved the Routers itself: what dsh now holds is the latest.
  ctx.on("loader/volatile-update", () => service.configChanged());
  try {
    ctx.llm.registerAdapter([ROUTER_PROVIDER], new RouterAdapter(service));
  } catch (error) {
    ctx.logger.error(
      `paseo-harness-router: the "${ROUTER_PROVIDER}" route is already registered, for example by a provider named "${ROUTER_PROVIDER}"; rename that provider to use Model Routers (${errorText(error)})`,
    );
  }
}
