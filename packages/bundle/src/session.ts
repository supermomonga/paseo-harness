import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import type { Context } from "@deepseek-ai/cordis";
import type { Agent, AgentHandle } from "@deepseek-ai/dsh-agent";
import { createUserMessage, type ContentBlock, type TokenUsage, type UserMessage } from "@deepseek-ai/dsh-llm";
import * as McpClient from "@deepseek-ai/dsh-mcp-client";
import { SessionSeq, type SessionEvent, type SessionId } from "@deepseek-ai/dsh-session";
import type {} from "@deepseek-ai/dsh-session-data";
import type { SessionStatsProjection } from "@deepseek-ai/dsh-session-stats/types";
import { defineTool } from "@deepseek-ai/dsh-tools";
import type { JsonValue } from "@getpaseo/protocol/agent-types";
import type {
  ProviderCommand,
  ProviderConfigChanges,
  ProviderInput,
  ProviderMetric,
  ProviderPersistence,
  ProviderPrompt,
  ProviderTimelineItem,
  ProviderUsage,
} from "@getpaseo/plugin/server/provider";
import {
  ROUTER_PROVIDER,
  type AgentRouterState,
  type ChildSettledNotice,
  type HarnessQueryCall,
  type HarnessSessionContext,
  type HarnessState,
} from "../../provider/server/protocol.js";
import { routeKey, waitText } from "../../provider/shared/router-rules.js";
import { formatTokensPerSecond } from "../../provider/shared/format.js";
import { DEFAULT_PROFILE_ID, PROFILE_OPTION } from "../../provider/shared/profile-rules.js";
import { inactivePlugins } from "./bundles.js";
import { entryConfig } from "./config-editor.js";
import { GoalController } from "./goal.js";
import { JobsController } from "./jobs.js";
import { fetchQuota, quotaSupported } from "./quota.js";
import { rewindBoundary } from "./rewind.js";
import { buildTrajectory, trajectoryDetail, type TrajectoryEvent } from "./trajectory.js";
import { hiddenRouteIds, listRoutes, parseRouteId, reasoningEffortOf, routeId, routerServiceOf, thinkingOptionsFor, type Route, type RouteDetails } from "./catalog.js";
import type { HostChannel } from "./channel.js";
import { promptText, toDshContent } from "./content.js";
import { withSubagentLimits } from "./plugin-settings.js";
import { DEFAULT_MODE, LEGACY_PLAN_MODE, MODES, modeById, PLAN_CONTROL, PLAN_OPTION, type ModeDefinition } from "./modes.js";
import { Permissions, type PermissionState } from "./permissions.js";
import { paseoSystemPrompt, PASEO_SECTION_ORDER, subagentGuidance } from "./prompts.js";
import { ChildDirectory, registerSubagentTools, settledNoticeText } from "./subagent-tools.js";
import { contentText, parseArguments, toolDetail } from "./tool-detail.js";
import { toolJobsNoticeItem } from "./tool-jobs-notice.js";
import type { RouterEvent } from "./router.js";
import { MemoryController } from "./memory.js";
import { mcpToolIdentity } from "./mcp-tool.js";

declare module "@deepseek-ai/dsh-llm/types" {
  interface MessageSourceMap {
    "paseo-child-settled": { kind: "paseo-child-settled"; form: "notice"; summary: string; name: string };
  }
}

type OpenInput = Extract<ProviderInput, { type: "session.open" }>;

const PERSISTENCE_VERSION = 1;

interface PersistedState {
  dshSessionId: string;
  allowed: string[];
}

function readPersisted(persistence: ProviderPersistence | undefined): PersistedState | undefined {
  if (persistence?.version !== PERSISTENCE_VERSION) return undefined;
  const data = persistence.data as Partial<PersistedState> | null;
  if (!data || typeof data.dshSessionId !== "string") return undefined;
  return { dshSessionId: data.dshSessionId, allowed: Array.isArray(data.allowed) ? data.allowed.filter((v) => typeof v === "string") : [] };
}

interface TurnState {
  readonly id: string;
  readonly dshTurn: number;
  readonly startedAt: number;
  usage: { input: number; cached: number; output: number };
}

interface StreamBlock {
  kind: "text" | "reasoning";
  text: string;
}

interface SessionProjectionReader {
  getProjections(session: unknown, keys: readonly string[]): { values: { sessionStats?: SessionStatsProjection } };
}

const STREAM_FLUSH_MS = 60;
/** Watchers can report several skill changes at once; send Paseo one updated command catalog. */
const COMMANDS_REFRESH_MS = 100;

/** dsh's todo tool; its list arrives as a todo/write event. */
const TODO_TOOL = "todo_write";

/** One Paseo session, served by one dsh agent in this process. */
export class HarnessSession {
  private agent!: Agent;
  private handle!: AgentHandle;
  private mode: ModeDefinition;
  /** dsh's plan mode as this session last set or observed it; a toggle independent of the mode (ADR 13). */
  private plan = false;
  private routes: RouteDetails[] = [];
  /** The context window of the current Route, as `emitConfig` last resolved it; `routes` is loaded unresolved. */
  private resolvedContextWindow: number | undefined;
  private readonly turnQueue: string[] = [];
  private turn: TurnState | undefined;
  private readonly totals = { turns: 0, input: 0, cached: 0, output: 0 };
  /** dsh's whole-log decode timing at open, so Tokens/s covers this process's turns like the other session metrics. */
  private statsBaseline = { decodeMs: 0, decodeTokens: 0 };
  private readonly streams = new Map<string, { turn: number; step: number; blocks: Map<number, StreamBlock> }>();
  private readonly dirty = new Set<string>();
  private flushTimer: NodeJS.Timeout | undefined;
  private commandsTimer: NodeJS.Timeout | undefined;
  private commandsRefresh: Promise<void> = Promise.resolve();
  private commandsSignature: string | undefined;
  private readonly toolCalls = new Map<string, { name: string; args: Record<string, unknown> }>();
  /** Synthetic `tool_call`s for job completion notices that arrived before their turn started. */
  private readonly pendingToolJobItems: ProviderTimelineItem[] = [];
  private readonly permissionState: PermissionState = { allowed: new Set() };
  private readonly permissions: Permissions;
  readonly children = new ChildDirectory();
  private readonly goal: GoalController;
  private readonly jobs: JobsController;
  private readonly context: HarnessSessionContext;
  /** Whether Paseo shows a todo list; dsh's list lasts until the next turn starts. */
  private todoListed = false;
  private stateTimer: NodeJS.Timeout | undefined;
  /** Pending and last subscription-usage reads, by provider (ADR 18). */
  private readonly quotaTimers = new Map<string, NodeJS.Timeout>();
  private readonly quotaLast = new Map<string, number>();
  private structured: { schema: JsonValue; turnId?: string; value?: JsonValue } | undefined;
  /** Registers `structured_output` while `structured` is set, and removes it afterwards. */
  private syncStructuredTool: () => void = () => {};
  private readonly disposers: Array<() => void> = [];
  private closed = false;
  /** The Model Router this agent uses, as its pill shows it (ADR 35). */
  private routerState: AgentRouterState | null = null;
  private reportedUsageProvider: string | null | undefined = undefined;
  private routerNotices = 0;
  private memory: MemoryController | undefined;

  constructor(
    private readonly ctx: Context,
    private readonly channel: HostChannel,
    private readonly input: OpenInput,
    hostContext: HarnessSessionContext,
  ) {
    // dsh's subagent settings decide how deep and how many `subagent` children run (ADR 23).
    this.context = withSubagentLimits(ctx, hostContext);
    this.mode = modeById(input.config.mode) ?? modeById(DEFAULT_MODE)!;
    this.permissions = new Permissions({
      sessionId: input.sessionId,
      channel,
      state: this.permissionState,
      mode: () => this.mode,
      toolPolicy: input.config.toolPolicy,
      mcpServers: new Set(Object.keys(input.config.mcpServers)),
      persist: () => this.emitPersistence(),
    });
    this.goal = new GoalController(ctx, () => this.agent);
    this.jobs = new JobsController(ctx, () => this.agent);
  }

  get sessionId(): string {
    return this.input.sessionId;
  }

  private has(capability: string): boolean {
    return this.context.capabilities.includes(capability);
  }

  // --- open ---------------------------------------------------------------------------------

  async open(): Promise<void> {
    const { config } = this.input;
    const persisted = readPersisted(this.input.persistence);
    for (const key of persisted?.allowed ?? []) this.permissionState.allowed.add(key);
    this.routes = await listRoutes(this.ctx, { resolve: false });
    // dsh does not fall back to its default Route when an agent is created without one.
    const fallback = this.ctx.agentDefaultModel.currentSelection();
    const route = parseRouteId(config.model) ?? { provider: fallback.provider, model: fallback.model };
    const effort = config.model ? reasoningEffortOf(config.thinkingOption) : (reasoningEffortOf(config.thinkingOption) ?? fallback.reasoningEffort);
    const agentOptions = { provider: route.provider, model: route.model, ...(effort ? { reasoningEffort: effort } : {}) };
    const setup = (agentCtx: Context, agent: Agent) => this.setup(agentCtx, agent);
    if (persisted) {
      if (this.ctx.sessions.get(persisted.dshSessionId as SessionId) !== undefined)
        throw new Error("This dsh session is already open in another process.");
      this.handle = await this.ctx.agents.resume({
        resumeSessionId: persisted.dshSessionId as SessionId,
        ...(config.model ? { agentOptions } : {}),
        setup,
      });
    } else {
      this.handle = await this.ctx.agents.create({
        sessionId: randomUUID() as SessionId,
        meta: { cwd: await realpath(config.cwd).catch(() => config.cwd) },
        agentOptions,
        setup,
      });
    }
    this.agent = this.handle.agent;
    await this.ctx.sessions.flush(this.agent.session);
    const stats = this.sessionStats();
    if (stats !== undefined) this.statsBaseline = { decodeMs: stats.decodeMs, decodeTokens: stats.decodeTokens };
    // A resumed session restores dsh's own permission preset; Paseo's saved mode wins.
    if (!persisted || this.ctx.permissionPresets.current(this.agent.session) !== this.mode.preset) this.applyMode(this.mode);
    // Paseo stores the plan toggle with the agent; a resumed dsh session restores its own state,
    // which Paseo's saved value overrides. Agents saved with the former "plan" mode open with it on.
    const requested = config.providerOptions?.[PLAN_OPTION];
    const plan = typeof requested === "boolean" ? requested : config.mode === LEGACY_PLAN_MODE ? true : undefined;
    this.plan = this.ctx.planMode.get(this.agent).active;
    if (plan !== undefined && plan !== this.plan) this.setPlan(plan);
    this.channel.emit({
      type: "session.opened",
      requestId: this.input.requestId,
      sessionId: this.sessionId,
      capabilities: this.context.capabilities,
      restoration: "core",
      persistence: this.persistence(),
      cwd: config.cwd,
    });
    if (persisted && this.input.history === "replay") this.replay();
    await this.emitConfig();
    this.disposers.push(this.ctx.on("skills/change", () => this.scheduleCommandsRefresh()));
    this.disposers.push(this.ctx.on("commands/change", () => this.scheduleCommandsRefresh()));
    // The Skills a Harness profile leaves out change with its configuration, which dsh reloads live.
    this.disposers.push(this.ctx.on("loader/config-update", () => this.scheduleCommandsRefresh()));
    await this.refreshCommands();
    this.channel.emit({ type: "session.ready", requestId: this.input.requestId, sessionId: this.sessionId });
    this.sendState();
    await this.reportProfile();
  }

  /** Tells the user when the agent runs without the Harness profile or the dsh plugins it should have (ADR 65). */
  private async reportProfile(): Promise<void> {
    const profile = this.context.profile;
    if (profile === undefined) return;
    const warn = (message: string) => this.emitItem({ type: "notification", id: `profile:${randomUUID()}`, level: "warning", message });
    if (profile.deleted !== undefined) warn(`The Harness profile "${profile.deleted}" was deleted. This agent now uses "${profile.name}".`);
    const inactive = await inactivePlugins(this.ctx).catch((error: unknown) => {
      this.channel.log("warn", `Could not check the dsh plugins: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    });
    if (inactive.length > 0)
      warn(`Some dsh plugins of the Harness profile "${profile.name}" do not run. See Settings → Plugins → Paseo Harness → Harness profiles.\n${inactive.map((plugin) => `- ${plugin}`).join("\n")}`);
  }

  private async setup(agentCtx: Context, agent: Agent): Promise<void> {
    const { config } = this.input;
    for (const [serverName, server] of Object.entries(config.mcpServers)) {
      if (!/^[A-Za-z0-9_-]{1,32}$/u.test(serverName)) {
        this.channel.log("warn", `Skipped MCP server "${serverName}": dsh needs 1-32 letters, digits, underscores, or hyphens.`);
        continue;
      }
      if (server.type === "sse") {
        this.channel.log("warn", `Skipped MCP server "${serverName}": dsh does not support SSE servers.`);
        continue;
      }
      const options =
        server.type === "stdio"
          ? { transport: "stdio" as const, serverName, command: server.command, args: server.args ?? [], env: server.env ?? {}, cwd: config.cwd }
          : { transport: "streamable-http" as const, serverName, url: server.url, headers: server.headers ?? {} };
      try {
        await agentCtx.plugin(McpClient, McpClient.Config({ ...options, failOnStartupError: false }));
      } catch (error) {
        this.channel.log("warn", `MCP server "${serverName}" did not start: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    agentCtx.systemPrompt.section({
      name: "paseo-harness:agents",
      order: PASEO_SECTION_ORDER,
      text: subagentGuidance(this.context, this.context.childName),
      interpolate: false,
    });
    if (config.systemPrompt?.trim())
      agentCtx.systemPrompt.section({
        name: "paseo-harness:paseo",
        order: PASEO_SECTION_ORDER + 1,
        text: paseoSystemPrompt(config.systemPrompt),
        interpolate: false,
      });
    agentCtx.systemPrompt.context({
      name: "paseo-harness:structured-output",
      order: PASEO_SECTION_ORDER,
      text: () =>
        this.structured
          ? `This turn must end with a structured answer. When you are done, call structured_output once with a value that matches this JSON schema:\n${JSON.stringify(this.structured.schema)}`
          : "",
    });
    const router = routerServiceOf(this.ctx);
    registerSubagentTools(agentCtx, {
      channel: this.channel,
      children: this.children,
      context: this.context,
      cwd: config.cwd,
      ...(router ? { routers: router.routers().map((entry) => ({ id: entry.id, name: entry.name })) } : {}),
    });
    if (router) this.disposers.push(router.on((event) => this.onRouterEvent(event)));
    const structuredOutput = defineTool({
      name: "structured_output",
      description: "Deliver this turn's final answer as JSON that matches the schema in your instructions. Ends the turn.",
      parameters: { value: { type: "json", required: true, description: "The answer, matching the schema." } },
      output: {
        schema: { type: "object", additionalProperties: false, properties: { accepted: { type: "boolean", required: true } } },
        render: () => [{ type: "text", text: "structured answer recorded" }],
      },
      execute: (args, exec) => {
        if (this.structured) this.structured.value = args.value as JsonValue;
        exec.concludeTurn();
        return Promise.resolve({ accepted: true });
      },
    });
    // dsh has no conditional registration: the tool is registered only while a structured answer is due.
    let unregisterStructured: (() => void) | undefined;
    this.syncStructuredTool = () => {
      if (this.structured !== undefined && unregisterStructured === undefined) unregisterStructured = agentCtx.tools.register(structuredOutput);
      else if (this.structured === undefined && unregisterStructured !== undefined) {
        unregisterStructured();
        unregisterStructured = undefined;
      }
    };
    this.disposers.push(this.permissions.attach(agentCtx, agent));
    this.disposers.push(this.goal.watch(agentCtx, () => String(agent.session.id), () => this.scheduleState()));
    this.disposers.push(this.jobs.watch(agent.session.id, () => this.scheduleState()));
    agentCtx.on("session/event", (session, event) => {
      if (session === agent.session) this.onEvent(event, false);
    });
    agentCtx.on("agent/assistant-stream", ({ agent: streaming, frame }) => {
      if (streaming === agent) this.onStream(frame);
    });
    if (this.context.depth === 0) {
      const memory = new MemoryController({
        ctx: this.ctx,
        agentCtx,
        agent,
        cwd: agent.session.header.cwd ?? config.cwd,
        depth: this.context.depth,
        modeId: () => this.mode.id,
        route: () => this.memoryRoute(),
        log: (level, message) => this.channel.log(level, message),
        onStateChange: () => this.scheduleState(),
      });
      this.memory = memory;
      await memory.setup();
    }
  }

  // --- configuration ------------------------------------------------------------------------

  private currentRoute(): Route | undefined {
    const current = this.agent.model.current();
    return current ? { provider: current.provider, model: current.model } : undefined;
  }

  private async emitConfig(): Promise<void> {
    const route = this.currentRoute();
    const selected = this.agent.model.current();
    const id = route ? routeId(route) : undefined;
    let info: Awaited<ReturnType<Context["llm"]["resolveModelInfo"]>> | undefined;
    if (route) info = await this.ctx.llm.resolveModelInfo(route.provider, route.model, AbortSignal.timeout(8_000)).catch(() => undefined);
    this.resolvedContextWindow = info?.context?.contextWindow;
    // Routes a Model Router hides stay out (ADR 36), but the agent's own model stays in.
    const hidden = hiddenRouteIds(this.ctx);
    const models = this.routes.filter((entry) => entry.model.id === id || !hidden.has(entry.model.id)).map((entry) => entry.model);
    if (id && !models.some((model) => model.id === id)) models.push({ id, label: id });
    const thinkingOptions = route ? await thinkingOptionsFor(this.ctx, route, info) : [];
    this.refreshRouterState();
    this.sendUsageTarget();
    this.channel.emit({
      type: "session.config",
      sessionId: this.sessionId,
      config: {
        ...(id ? { model: id } : {}),
        mode: this.mode.id,
        ...(thinkingOptions.length > 0 ? { thinkingOption: selected?.reasoningEffort ? String(selected.reasoningEffort) : "default" } : {}),
        models,
        modes: MODES.map((mode) => mode.mode),
        thinkingOptions,
        controls: [PLAN_CONTROL],
        providerOptions: { [PLAN_OPTION]: this.plan, ...(this.context.profile?.chosen ? { [PROFILE_OPTION]: this.profileId } : {}) },
      },
    });
  }

  private get profileId(): string {
    return this.context.profile?.id ?? DEFAULT_PROFILE_ID;
  }

  private async emitCommands(): Promise<void> {
    const commands: ProviderCommand[] = [];
    try {
      for (const command of this.ctx.commands.list(this.agent))
        commands.push({
          name: command.name,
          description: command.description,
          kind: "command",
          ...(command.input?.hint ? { argumentHint: command.input.hint } : {}),
        });
    } catch {
      // A profile without commands still offers skills.
    }
    try {
      const skills = await this.ctx.skills.list({ cwd: this.input.config.cwd });
      const excluded = entryConfig(this.ctx, "tool-skill")?.excludedSkills;
      const left = new Set(Array.isArray(excluded) ? excluded : []);
      for (const skill of skills)
        if (skill.invocation.userInvocable && !left.has(skill.name) && !commands.some((c) => c.name === skill.name))
          commands.push({ name: skill.name, description: skill.description, kind: "skill" });
    } catch (error) {
      this.channel.log("warn", `Could not list skills: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (this.closed) return;
    const signature = JSON.stringify(commands);
    if (signature === this.commandsSignature) return;
    this.commandsSignature = signature;
    this.channel.emit({ type: "session.commands", sessionId: this.sessionId, commands });
  }

  private refreshCommands(): Promise<void> {
    const next = this.commandsRefresh.then(() => this.emitCommands());
    this.commandsRefresh = next.catch((error) => {
      this.channel.log("warn", `Could not update commands: ${error instanceof Error ? error.message : String(error)}`);
    });
    return next;
  }

  private scheduleCommandsRefresh(): void {
    if (this.closed || this.commandsTimer !== undefined) return;
    this.commandsTimer = setTimeout(() => {
      this.commandsTimer = undefined;
      if (this.closed) return;
      void this.refreshCommands().catch(() => {});
    }, COMMANDS_REFRESH_MS);
    this.commandsTimer.unref?.();
  }

  private applyMode(mode: ModeDefinition): void {
    this.mode = mode;
    this.ctx.permissionPresets.set(this.agent.session, mode.preset);
  }

  /** Turns dsh's plan mode on or off. Inside a turn, dsh applies it at the next step. */
  private setPlan(active: boolean): void {
    const outcome = this.ctx.planMode.set(this.agent, active);
    if (outcome === "cancelled") throw new Error("dsh refused to change plan mode");
    this.plan = active;
  }

  async configure(requestId: string, changes: ProviderConfigChanges): Promise<void> {
    try {
      const options = changes.providerOptions ?? {};
      const unknown = Object.keys(options).filter((key) => key !== PLAN_OPTION && key !== PROFILE_OPTION);
      if (unknown.length > 0) throw new Error(`paseo-harness has no provider option ${unknown.join(", ")}`);
      const profile = options[PROFILE_OPTION];
      if (profile !== undefined && profile !== null && profile !== this.profileId && this.context.profile?.deleted === undefined) throw new Error("An agent keeps the Harness profile it was created with. Create another agent to use a different one.");
      const plan = options[PLAN_OPTION];
      if (plan !== undefined && plan !== null && typeof plan !== "boolean") throw new Error(`${PLAN_OPTION} must be true or false`);
      if (changes.model !== undefined || changes.thinkingOption !== undefined) {
        const current = this.agent.model.current();
        const route = changes.model ? parseRouteId(changes.model) : current ? { provider: current.provider, model: current.model } : undefined;
        if (changes.model && route === undefined) throw new Error(`Unknown model ${changes.model}`);
        if (route) {
          const effort =
            changes.thinkingOption !== undefined
              ? reasoningEffortOf(changes.thinkingOption)
              : changes.model
                ? undefined
                : current?.reasoningEffort;
          this.agent.model.select({ provider: route.provider, model: route.model, ...(effort ? { reasoningEffort: effort } : {}) });
        }
      }
      if (changes.mode !== undefined) {
        const mode = modeById(changes.mode ?? DEFAULT_MODE);
        if (mode === undefined) throw new Error(`Unknown mode ${changes.mode}`);
        this.applyMode(mode);
      }
      if (plan !== undefined && (plan ?? false) !== this.plan) this.setPlan(plan ?? false);
      await this.emitConfig();
      this.channel.emit({ type: "request.completed", requestId });
    } catch (error) {
      this.channel.emit({ type: "request.failed", requestId, error: { message: error instanceof Error ? error.message : String(error) } });
    }
  }

  // --- prompts and turns --------------------------------------------------------------------

  async prompt(prompt: ProviderPrompt): Promise<void> {
    const result = (value: Parameters<HostChannel["emit"]>[0]) => this.channel.emit(value);
    try {
      let content: ContentBlock[];
      let text: string;
      if (prompt.input.type === "command") {
        const { name, arguments: args } = prompt.input;
        const line = `/${name}${args ? ` ${args}` : ""}`;
        const command = safeList(() => this.ctx.commands.list(this.agent)).find((entry) => entry.name === name);
        if (command) {
          const execution = await this.ctx.commands.execute(this.agent, line, [], AbortSignal.timeout(600_000));
          void execution;
          result({ type: "session.prompt_result", sessionId: this.sessionId, clientMessageId: prompt.clientMessageId, result: { type: "completed" } });
          await this.emitConfig();
          return;
        }
        content = [{ type: "text", text: line }];
        text = line;
      } else {
        const images = this.imagesSupported();
        content = await toDshContent(this.ctx, prompt.input.content, { imagesSupported: images });
        text = promptText(prompt.input.content);
      }
      if (prompt.outputSchema !== undefined) {
        this.structured = { schema: prompt.outputSchema };
        this.syncStructuredTool();
      }
      await this.memory?.refresh();
      const message = createUserMessage({ content, source: { kind: "user" } }) as UserMessage;
      const running = this.agent.status === "running" && this.turn !== undefined;
      if (running && prompt.delivery === "steer") {
        this.agent.steer(message);
        this.emitItem(userItem(String(message.id), text, prompt.clientMessageId));
        result({ type: "session.prompt_result", sessionId: this.sessionId, clientMessageId: prompt.clientMessageId, result: { type: "steer", turnId: this.turn!.id } });
        return;
      }
      const turnId = randomUUID();
      this.turnQueue.push(turnId);
      if (this.structured && this.structured.turnId === undefined) this.structured.turnId = turnId;
      this.emitItem(userItem(String(message.id), text, prompt.clientMessageId));
      result({ type: "session.prompt_result", sessionId: this.sessionId, clientMessageId: prompt.clientMessageId, result: { type: "turn", turnId } });
      this.agent.followup(message);
    } catch (error) {
      result({
        type: "session.prompt_result",
        sessionId: this.sessionId,
        clientMessageId: prompt.clientMessageId,
        result: { type: "failed", error: { message: error instanceof Error ? error.message : String(error), ...(isCoded(error) ? { code: error.code } : {}) } },
      });
    }
  }

  private imagesSupported(): boolean {
    const route = this.currentRoute();
    if (!route) return false;
    const entry = this.routes.find((candidate) => candidate.model.id === routeId(route));
    return entry?.model.metadata?.images === true;
  }

  /**
   * Rewinds the conversation to before a user message (Paseo's "Rewind conversation"). dsh logs
   * are append-only, so, as dsh's own fork does, a new dsh session is created from the events
   * before the message; Paseo then reopens the agent from the new persistence and replays it.
   */
  async revert(requestId: string, token: unknown, scope: string): Promise<void> {
    try {
      if (scope !== "conversation") throw new Error("paseo-harness can rewind the conversation only, not files");
      const messageId = (token as { messageId?: unknown } | null)?.messageId;
      if (typeof messageId !== "string") throw new Error("This message cannot be rewound");
      if (this.agent.status === "running") {
        this.agent.cancel({ kind: "user" });
        await Promise.race([this.agent.whenIdle(), delay(10_000)]);
      }
      await this.ctx.sessions.flush(this.agent.session);
      const events = this.agent.session.snapshotEvents();
      const boundary = rewindBoundary(events, messageId);
      if (boundary < 0) throw new Error("The first event of a session cannot be rewound; start a new agent instead");
      const route = this.currentRoute();
      const fallback = this.ctx.agentDefaultModel.currentSelection();
      const cwd = this.agent.session.header.cwd;
      const data = await this.agent.session.readonlyView().fork(randomUUID() as SessionId, {
        at: SessionSeq(boundary),
        meta: { ...(cwd !== undefined ? { cwd } : {}) },
      });
      const fork = await this.ctx.agents.createFromData(data, {
        agentOptions: route ?? { provider: fallback.provider, model: fallback.model },
      });
      const forkedId = String(fork.agent.session.header.id);
      try {
        await this.ctx.sessions.flush(fork.agent.session);
      } finally {
        await fork.dispose();
      }
      this.channel.emit({
        type: "session.persistence",
        sessionId: this.sessionId,
        persistence: { version: PERSISTENCE_VERSION, data: { dshSessionId: forkedId, allowed: [...this.permissionState.allowed] } },
      });
      this.memory?.rewind();
      this.channel.emit({ type: "request.completed", requestId });
    } catch (error) {
      this.channel.emit({ type: "request.failed", requestId, error: { message: error instanceof Error ? error.message : String(error) } });
    }
  }

  interrupt(requestId: string): void {
    this.permissions.cancelAll();
    if (this.agent.status === "running") this.agent.cancel({ kind: "user" });
    this.channel.emit({ type: "request.completed", requestId });
  }

  permission(permissionId: string, response: Parameters<Permissions["respond"]>[1]): void {
    this.permissions.respond(permissionId, response);
  }

  canStopRuntime(requestId: string): void {
    const goal = this.goal.current();
    const canStop =
      this.agent.status === "idle" &&
      this.permissions.pendingCount === 0 &&
      this.children.running() === 0 &&
      !this.jobs.hasRunning() &&
      !(this.memory?.busy ?? false) &&
      !(goal?.phase === "active" && goal.activation === "armed");
    this.channel.emit({ type: "session.can_stop_runtime", requestId, sessionId: this.sessionId, canStop });
  }

  /** A `subagent` child settled: tell the agent the way dsh tells it about its own subagents. */
  childSettled(notice: ChildSettledNotice): void {
    this.children.settled(notice);
    const text = settledNoticeText(notice);
    const message = createUserMessage({
      content: [{ type: "text", text }],
      source: { kind: "paseo-child-settled", form: "notice", summary: text.split("\n")[0]!.slice(0, 120), name: notice.name },
    }) as UserMessage;
    if (this.agent.status === "running") this.agent.steer(message);
    else this.agent.followup(message);
  }

  async close(requestId: string): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.commandsTimer !== undefined) {
      clearTimeout(this.commandsTimer);
      this.commandsTimer = undefined;
    }
    this.permissions.cancelAll();
    try {
      if (this.agent.status === "running") this.agent.cancel({ kind: "user" });
      await Promise.race([this.agent.whenIdle(), delay(10_000)]);
      await this.memory?.close();
      await this.ctx.sessions.flush(this.agent.session);
      await this.handle.dispose();
    } catch (error) {
      this.channel.log("warn", `Closing the dsh session failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    for (const dispose of this.disposers) dispose();
    routerServiceOf(this.ctx)?.forget(this.routerKey());
    for (const timer of this.quotaTimers.values()) clearTimeout(timer);
    this.quotaTimers.clear();
    this.channel.emit({ type: "request.completed", requestId });
  }

  /**
   * Reads a provider's subscription usage after a response from it, so the plugin's reading stays
   * fresh while a session runs: a few seconds after the response, since the provider counts it
   * only then, and at most once per QUOTA_GAP_MS.
   */
  private refreshQuota(provider: string): void {
    if (this.quotaTimers.has(provider) || this.closed) return;
    const wait = Math.max(QUOTA_SETTLE_MS, (this.quotaLast.get(provider) ?? 0) + QUOTA_GAP_MS - Date.now());
    const timer = setTimeout(() => {
      this.quotaTimers.delete(provider);
      this.quotaLast.set(provider, Date.now());
      fetchQuota(this.ctx, provider).then(
        (reading) => {
          if (!this.closed) this.channel.send({ type: "quota", reading });
        },
        (error: unknown) => this.channel.log("warn", `Reading ${provider}'s usage failed: ${error instanceof Error ? error.message : String(error)}`),
      );
    }, wait);
    timer.unref?.();
    this.quotaTimers.set(provider, timer);
  }

  // --- Model Routers (ADR 35) ---------------------------------------------------------------

  /** The key a Model Router knows this session by: dsh's session ID, which requests carry. */
  private routerKey(): string {
    return String(this.agent.session.id);
  }

  /** The Route that answered last when this agent uses a Model Router. */
  private servedRoute(): Route | undefined {
    if (this.currentRoute()?.provider !== ROUTER_PROVIDER) return undefined;
    return routerServiceOf(this.ctx)?.served(this.routerKey());
  }

  /** The model provider of the current model, or of a Model Router's active Route. */
  private activeModelProvider(): string | undefined {
    if (this.agent === undefined) return undefined;
    const route = this.currentRoute();
    if (route === undefined) return undefined;
    if (route.provider !== ROUTER_PROVIDER) return route.provider;
    return routerServiceOf(this.ctx)?.activeRoute(route.model, this.routerKey())?.provider;
  }

  /** Tells the Provider Plugin which provider's usage belongs to this session before model changes reach Paseo. */
  private sendUsageTarget(): void {
    const provider = this.activeModelProvider() ?? null;
    if (provider === this.reportedUsageProvider) return;
    this.reportedUsageProvider = provider;
    this.channel.send({ type: "usage.target", provider });
  }

  private onRouterEvent(event: RouterEvent): void {
    if (this.closed) return;
    this.sendUsageTarget();
    if (event.type !== "changed") {
      if (event.session !== this.routerKey()) return;
      void this.routerNotice(event).catch((error: unknown) => this.channel.log("warn", `A Model Router notice failed: ${error instanceof Error ? error.message : String(error)}`));
    }
    this.refreshRouterState();
  }

  /** Tells the timeline when a Model Router changes Routes or waits for one to recover. */
  private async routerNotice(event: Exclude<RouterEvent, { type: "changed" }>): Promise<void> {
    const router = routerServiceOf(this.ctx);
    if (router === undefined) return;
    const label = (route: Route) => router.label(route);
    const passed = async () => (await Promise.all(event.passed.map(async (note) => `${await label(note.route)}: ${note.reason}`))).join("; ");
    let level: "info" | "warning" = "info";
    let message: string | undefined;
    if (event.type === "waiting") {
      level = "warning";
      message = `${event.router.name}: no Route can serve now; waiting ${waitText(event.until - Date.now())} for one to recover (${await passed()})`;
    } else if (event.previous !== undefined && routeKey(event.previous) !== routeKey(event.route)) {
      const order = event.router.routes.map(routeKey);
      const back = order.indexOf(routeKey(event.route)) < order.indexOf(routeKey(event.previous));
      const why = event.passed.length > 0 ? ` (${await passed()})` : "";
      message = back ? `${event.router.name}: back to ${await label(event.route)}${why}` : `${event.router.name}: switched to ${await label(event.route)}${why}`;
    } else if (event.waited) message = `${event.router.name}: resumed with ${await label(event.route)}`;
    else if (event.previous === undefined && event.passed.length > 0) message = `${event.router.name}: using ${await label(event.route)} (${await passed()})`;
    if (message === undefined || this.closed) return;
    this.emitItem({ type: "notification", id: `router:${Date.now()}:${++this.routerNotices}`, level, message });
  }

  /** Reads the Model Router this agent uses again, for its pill. */
  private refreshRouterState(): void {
    const route = this.agent ? this.currentRoute() : undefined;
    const router = routerServiceOf(this.ctx);
    const next = route?.provider === ROUTER_PROVIDER && router ? router.agentState(route.model, this.routerKey()) : Promise.resolve(null);
    void next.then(
      (state) => {
        if (JSON.stringify(state) === JSON.stringify(this.routerState)) return;
        this.routerState = state;
        this.scheduleState();
      },
      (error: unknown) => this.channel.log("warn", `Reading the Model Router's state failed: ${error instanceof Error ? error.message : String(error)}`),
    );
  }

  // --- plugin UI state and queries ----------------------------------------------------------

  /** Sends the goal and jobs to the host soon, coalescing bursts of changes. */
  scheduleState(): void {
    if (this.closed || !this.agent) return;
    this.stateTimer ??= setTimeout(() => {
      this.stateTimer = undefined;
      this.sendState();
    }, 100);
  }

  sendState(): void {
    if (this.closed || !this.agent) return;
    const memory = this.memory?.agentState();
    const state: HarnessState = {
      goal: this.goal.current(),
      jobs: this.jobs.list(),
      router: this.routerState,
      ...(memory !== undefined ? { memory } : {}),
    };
    this.channel.send({ type: "state", state });
  }

  /** The concrete Route to reuse for auxiliary memory work: never the Router itself. */
  private memoryRoute(): { provider: string; model: string } | undefined {
    const route = this.currentRoute();
    if (route === undefined) return undefined;
    if (route.provider === ROUTER_PROVIDER) return this.servedRoute();
    return route;
  }

  /** Answers a request from the host on behalf of the plugin's UI. */
  async query(call: HarnessQueryCall): Promise<unknown> {
    switch (call.method) {
      case "goal.action": {
        const goal = this.goal.act(call.params);
        this.scheduleState();
        return { goal };
      }
      case "jobs.output":
        return this.jobs.output(call.params);
      case "jobs.kill":
        return this.jobs.kill(call.params);
      case "trajectory.list": {
        const { rows, summary } = buildTrajectory(this.events());
        return { rows, summary };
      }
      case "trajectory.detail":
        return trajectoryDetail(buildTrajectory(this.events()), call.params.seq);
    }
  }

  private events(): readonly TrajectoryEvent[] {
    return this.agent.session.snapshotEvents() as readonly TrajectoryEvent[];
  }

  /** dsh's whole-log decode timing, or undefined when the session-stats unit is not mounted. */
  private sessionStats(): SessionStatsProjection | undefined {
    const projections = this.ctx.get("sessionProjections" as never) as SessionProjectionReader | undefined;
    try {
      return projections?.getProjections(this.agent.session, ["sessionStats"]).values.sessionStats;
    } catch {
      return undefined;
    }
  }

  private sessionTokensPerSecond(): number | undefined {
    const stats = this.sessionStats();
    if (stats === undefined) return undefined;
    return tokensPerSecond(stats.decodeTokens - this.statsBaseline.decodeTokens, stats.decodeMs - this.statsBaseline.decodeMs);
  }

  // --- events -------------------------------------------------------------------------------

  private persistence(): ProviderPersistence {
    return {
      version: PERSISTENCE_VERSION,
      data: { dshSessionId: String(this.agent.session.header.id), allowed: [...this.permissionState.allowed] } satisfies PersistedState,
    };
  }

  private emitPersistence(): void {
    this.channel.emit({ type: "session.persistence", sessionId: this.sessionId, persistence: this.persistence() });
  }

  private emitItem(item: ProviderTimelineItem): void {
    this.channel.emit({ type: "timeline.item", sessionId: this.sessionId, item });
  }

  /** Emits buffered job completions once the turn they belong to has started (ADR 37). */
  private flushPendingToolJobItems(): void {
    for (const item of this.pendingToolJobItems.splice(0)) this.emitItem(item);
  }

  private replay(): void {
    for (const event of this.agent.session.snapshotEvents()) this.onEvent(event, true);
  }

  private onEvent(event: SessionEvent, replay: boolean): void {
    const data = event.data as Record<string, unknown> & Record<string, any>;
    switch (event.type as string) {
      case "turn/start": {
        if (this.todoListed) {
          // dsh's todo list lasts until the next turn starts; an empty list hides Paseo's Tasks pill.
          this.todoListed = false;
          this.emitItem({ type: "todo", id: `todo:clear:${event.seq}`, items: [] });
        }
        if (replay) return;
        routerServiceOf(this.ctx)?.turnStarted(this.routerKey());
        const id = this.turnQueue.shift() ?? randomUUID();
        this.turn = { id, dshTurn: data.turn as number, startedAt: Date.now(), usage: { input: 0, cached: 0, output: 0 } };
        this.channel.emit({ type: "session.turn", sessionId: this.sessionId, turnId: id, state: "started" });
        this.flushPendingToolJobItems();
        return;
      }
      case "turn/end": {
        if (replay) {
          this.channel.emit({ type: "session.turn", sessionId: this.sessionId, turnId: `history:${data.turn}`, state: "completed" });
          return;
        }
        this.finishTurn(data.reason as { kind?: string; type?: string; error?: { message?: string; code?: string } } | string);
        return;
      }
      case "user/message": {
        const message = data as unknown as UserMessage;
        const sourceFields = message.source as unknown as Record<string, unknown> | undefined;
        const source = typeof sourceFields?.kind === "string" ? sourceFields.kind : undefined;
        const text = contentText(message.content as Array<{ type: string; text?: string }>);
        if (source === "user") {
          if (replay) this.emitItem(userItem(String(message.id), text));
          return;
        }
        if (source === "tool-jobs") {
          const item = toolJobsNoticeItem({
            seq: event.seq,
            messageId: String(message.id),
            summary: typeof sourceFields?.summary === "string" ? sourceFields.summary : "",
            text,
          });
          // A completion notice wakes an idle owner before dsh starts its turn; wait for
          // `session.turn` so Paseo files the row under the turn it caused (ADR 37).
          if (replay || this.turn !== undefined) this.emitItem(item);
          else this.pendingToolJobItems.push(item);
          return;
        }
        const notice = noticeText(source, sourceFields, text);
        if (notice !== undefined) this.emitItem({ type: "notification", id: `notice:${event.seq}`, level: "info", message: notice });
        return;
      }
      case "assistant/message": {
        const message = data.message as { content: ContentBlock[] };
        const turn = data.turn as number;
        const step = data.step as number;
        message.content.forEach((block, index) => {
          if (block.type === "text" && block.text.trim() !== "")
            this.emitItem({ type: "assistant_message", id: `assistant:${turn}:${step}:${index}`, text: block.text });
          else if (block.type === "reasoning" && "text" in block && typeof block.text === "string" && block.text.trim() !== "")
            this.emitItem({ type: "reasoning", id: `reasoning:${turn}:${step}:${index}`, text: block.text });
        });
        if (!replay && data.usage) this.recordUsage(data.usage as TokenUsage);
        if (!replay) {
          // A Model Router's answer counts against the Route that gave it.
          const source = (data.message as { source?: { provider?: unknown } }).source?.provider ?? this.currentRoute()?.provider;
          const provider = source === ROUTER_PROVIDER ? this.servedRoute()?.provider : source;
          if (typeof provider === "string" && quotaSupported(provider)) this.refreshQuota(provider);
        }
        return;
      }
      case "tool/call": {
        const callId = String(data.callId);
        const name = String(data.name);
        const args = parseArguments(data.arguments as string);
        this.toolCalls.set(callId, { name, args });
        // Paseo draws a todo_write call as task updates, and the todo/write event below draws the
        // list again; like Paseo's own OpenCode provider, only the list is shown.
        if (name === TODO_TOOL) return;
        const mcp = mcpToolIdentity(name);
        this.emitItem({
          type: "tool_call",
          id: `tool:${callId}`,
          callId,
          name,
          ...(mcp !== undefined ? { mcp } : {}),
          detail: toolDetail(name, args),
          status: "running",
          error: null,
        });
        return;
      }
      case "tool/result": {
        const message = data.message as { toolCallId: string; content?: Array<{ type: string; text?: string }>; isError?: boolean };
        const callId = String(message.toolCallId);
        const call = this.toolCalls.get(callId) ?? { name: "tool", args: {} };
        const output = contentText(message.content);
        const mcp = mcpToolIdentity(call.name);
        if (call.name === TODO_TOOL) {
          // A refused list never reaches todo/write; its failure shows as a plain tool call, without
          // the todos Paseo would draw as tasks.
          if (message.isError)
            this.emitItem({
              type: "tool_call",
              id: `tool:${callId}`,
              callId,
              name: call.name,
              ...(mcp !== undefined ? { mcp } : {}),
              detail: toolDetail(call.name, {}, output),
              status: "failed",
              error: output || "failed",
            });
          return;
        }
        const detail = toolDetail(call.name, call.args, output);
        if (message.isError)
          this.emitItem({
            type: "tool_call",
            id: `tool:${callId}`,
            callId,
            name: call.name,
            ...(mcp !== undefined ? { mcp } : {}),
            detail,
            status: "failed",
            error: output || "failed",
          });
        else
          this.emitItem({
            type: "tool_call",
            id: `tool:${callId}`,
            callId,
            name: call.name,
            ...(mcp !== undefined ? { mcp } : {}),
            detail,
            status: "completed",
            error: null,
          });
        return;
      }
      case "todo/write": {
        const todos = (data.todos ?? []) as Array<{ content: string; status: "pending" | "in_progress" | "completed" }>;
        this.todoListed = todos.length > 0;
        this.emitItem({
          type: "todo",
          id: `todo:${event.seq}`,
          // dsh rejects duplicate items, so the text is a stable id for Paseo's task diff.
          items: todos.map((todo) => ({ id: todo.content, text: todo.content, completed: todo.status === "completed", status: todo.status })),
        });
        return;
      }
      case "plan/mode": {
        // Approving a plan, `/plan`, and `/plan off` change dsh's plan mode on their own; Paseo
        // stores the value the session reports.
        if (replay || typeof data.active !== "boolean" || data.active === this.plan) return;
        this.plan = data.active;
        void this.emitConfig();
        return;
      }
      case "compaction/start":
        this.emitItem({ type: "compaction", id: `compaction:${data.compactionId}`, status: "loading" });
        return;
      case "compaction/end":
        this.emitItem({ type: "compaction", id: `compaction:${data.compactionId}`, status: "completed" });
        return;
      default:
        return;
    }
  }

  private finishTurn(reason: { kind?: string; type?: string; error?: { message?: string; code?: string } } | string): void {
    this.flushStreams();
    const turn = this.turn;
    this.turn = undefined;
    if (turn === undefined) return;
    if (this.structured && this.structured.turnId === turn.id) {
      if (this.structured.value !== undefined)
        this.emitItem({ type: "assistant_message", id: `structured:${turn.id}`, text: JSON.stringify(this.structured.value) });
      this.structured = undefined;
      this.syncStructuredTool();
    }
    const kind = typeof reason === "string" ? reason : (reason.kind ?? reason.type ?? "completed");
    this.totals.turns++;
    const base = { type: "session.turn" as const, sessionId: this.sessionId, turnId: turn.id };
    if (kind === "aborted" || kind === "interrupted") this.channel.emit({ ...base, state: "canceled" });
    else if (kind === "error" || kind === "blocked") {
      const error = typeof reason === "string" ? undefined : reason.error;
      this.channel.emit({
        ...base,
        state: "failed",
        error: { message: error?.message ?? (kind === "blocked" ? "The turn was blocked" : "The turn failed"), ...(error?.code ? { code: error.code } : {}) },
      });
    } else this.channel.emit({ ...base, state: "completed", metrics: this.turnMetrics(turn) });
    if (this.has("session.metrics")) {
      const tps = this.sessionTokensPerSecond();
      this.channel.emit({
        type: "session.metrics",
        sessionId: this.sessionId,
        metrics: [
          { label: "Turns", value: String(this.totals.turns) },
          { label: "Tokens", value: `${formatTokens(this.totals.input)} ↑ · ${formatTokens(this.totals.output)} ↓` },
          ...(this.totals.input > 0 ? [{ label: "Cache", value: `${Math.round((this.totals.cached / this.totals.input) * 100)}%` }] : []),
          ...(tps !== undefined ? [{ label: "Tokens/s", value: formatTokensPerSecond(tps) }] : []),
        ],
      });
    }
  }

  private turnMetrics(turn: TurnState): ProviderMetric[] {
    const route = this.currentRoute();
    const metrics: ProviderMetric[] = [];
    if (route?.provider === ROUTER_PROVIDER) {
      // A Model Router shows the Route that answered, and itself.
      const served = this.servedRoute();
      metrics.push({ label: "Model", value: served ? routeId(served) : routeId(route) });
      metrics.push({ label: "Router", value: routerServiceOf(this.ctx)?.router(route.model)?.name ?? route.model });
    } else if (route) metrics.push({ label: "Model", value: routeId(route) });
    metrics.push({ label: "Elapsed", value: `${((Date.now() - turn.startedAt) / 1000).toFixed(1)}s` });
    if (turn.usage.input + turn.usage.output > 0)
      metrics.push({ label: "Tokens", value: `${formatTokens(turn.usage.input)} ↑ · ${formatTokens(turn.usage.output)} ↓` });
    if (turn.usage.input > 0) metrics.push({ label: "Cache", value: `${Math.round((turn.usage.cached / turn.usage.input) * 100)}%` });
    return metrics;
  }

  private recordUsage(usage: TokenUsage): void {
    const cached = usage.cacheReadTokens ?? 0;
    const input = usage.inputTokens + cached + (usage.cacheWriteTokens ?? 0);
    if (this.turn) {
      this.turn.usage.input += input;
      this.turn.usage.cached += cached;
      this.turn.usage.output += usage.outputTokens;
    }
    this.totals.input += input;
    this.totals.cached += cached;
    this.totals.output += usage.outputTokens;
    const providerUsage: ProviderUsage = { inputTokens: input, cachedInputTokens: cached, outputTokens: usage.outputTokens };
    try {
      providerUsage.contextWindowUsedTokens = this.ctx.tokenMeter.measure(this.agent.session).totalTokens;
    } catch {
      // The meter is optional.
    }
    const route = this.currentRoute();
    const window = route
      ? (this.routes.find((entry) => entry.model.id === routeId(route))?.model.contextWindowMaxTokens ?? this.resolvedContextWindow)
      : undefined;
    if (window) providerUsage.contextWindowMaxTokens = window;
    this.channel.emit({ type: "session.usage", sessionId: this.sessionId, ...(this.turn ? { turnId: this.turn.id } : {}), usage: providerUsage });
  }

  private onStream(frame: { type: string; attemptId?: unknown; turn?: number; step?: number; chunk?: { type: string; index?: number; text?: string } }): void {
    const attempt = String(frame.attemptId);
    if (frame.type === "start") {
      this.streams.set(attempt, { turn: frame.turn ?? 0, step: frame.step ?? 0, blocks: new Map() });
      return;
    }
    const stream = this.streams.get(attempt);
    if (stream === undefined) return;
    if (frame.type === "end") {
      this.flushStreams();
      this.streams.delete(attempt);
      return;
    }
    const chunk = frame.chunk;
    if (chunk === undefined || chunk.index === undefined) return;
    if (chunk.type !== "text-delta" && chunk.type !== "reasoning-delta") return;
    const kind = chunk.type === "text-delta" ? "text" : "reasoning";
    const block = stream.blocks.get(chunk.index) ?? { kind, text: "" };
    block.text += chunk.text ?? "";
    stream.blocks.set(chunk.index, block);
    this.dirty.add(`${attempt}:${chunk.index}`);
    this.flushTimer ??= setTimeout(() => this.flushStreams(), STREAM_FLUSH_MS);
  }

  private flushStreams(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    for (const key of this.dirty) {
      const separator = key.lastIndexOf(":");
      const stream = this.streams.get(key.slice(0, separator));
      const index = Number(key.slice(separator + 1));
      const block = stream?.blocks.get(index);
      if (!stream || !block || block.text.trim() === "") continue;
      const id = `${block.kind === "text" ? "assistant" : "reasoning"}:${stream.turn}:${stream.step}:${index}`;
      this.emitItem(block.kind === "text" ? { type: "assistant_message", id, text: block.text } : { type: "reasoning", id, text: block.text });
    }
    this.dirty.clear();
  }
}

/** A user message, live or replayed, under the dsh message id, with the token Paseo's rewind sends back. */
function userItem(messageId: string, text: string, clientMessageId?: string): ProviderTimelineItem {
  return {
    type: "user_message",
    id: `user:${messageId}`,
    messageId,
    text,
    ...(clientMessageId ? { clientMessageId } : {}),
    revertToken: { messageId },
  };
}

/** A timeline notice for a message dsh injected on its own, or undefined to keep it out of the timeline. */
function noticeText(kind: string | undefined, source: Record<string, unknown> | undefined, text: string): string | undefined {
  switch (kind) {
    case "paseo-child-settled":
      return text.split("\n")[0] ?? text;
    case "goal": {
      const round = typeof source?.round === "number" ? source.round : undefined;
      return round === undefined ? "Goal round started" : `Goal round ${round} started`;
    }
    default:
      return undefined;
  }
}

function safeList<T>(list: () => readonly T[]): readonly T[] {
  try {
    return list();
  } catch {
    return [];
  }
}

function isCoded(error: unknown): error is { code: string } {
  return typeof error === "object" && error !== null && typeof (error as { code?: unknown }).code === "string";
}

const QUOTA_SETTLE_MS = 3_000;
const QUOTA_GAP_MS = 30_000;

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function formatTokens(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
  return String(value);
}

/** Output tokens over decode wall time, or undefined when no timed output exists. */
export function tokensPerSecond(decodeTokens: number, decodeMs: number): number | undefined {
  if (decodeMs <= 0 || decodeTokens < 0) return undefined;
  return (decodeTokens / decodeMs) * 1000;
}
