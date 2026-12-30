import type { Context } from "@deepseek-ai/cordis";
import { defineTool } from "@deepseek-ai/dsh-tools";
import {
  PARENT_AGENT_NAME,
  ROUTER_PROVIDER,
  type ChildSettledNotice,
  type ChildSummary,
  type HarnessSessionContext,
} from "../../provider/server/protocol.js";
import { routeId } from "./catalog.js";
import type { HostChannel } from "./channel.js";
import { modeById, MODES } from "./modes.js";
import type { ProfileChoice } from "../../provider/shared/profile-rules.js";

const NAME = /^[a-z][a-z0-9-]{0,31}$/u;

/** The `subagent` children this session created, by name. */
export class ChildDirectory {
  private readonly byName = new Map<string, ChildSummary>();
  private readonly waiters = new Set<(notice: ChildSettledNotice) => void>();

  /** Names reserved by creations still in flight, so parallel creations never pick the same one. */
  private readonly reserved = new Set<string>();

  remember(child: ChildSummary): void {
    this.byName.set(child.name, child);
    this.reserved.delete(child.name);
  }

  /** Picks a unique name and holds it until {@link remember} or {@link release}. */
  reserve(requested: string | undefined, description: string): string {
    const name = childName(requested, description, this.names());
    this.reserved.add(name);
    return name;
  }

  release(name: string): void {
    this.reserved.delete(name);
  }

  get(name: string): ChildSummary | undefined {
    return this.byName.get(name);
  }

  names(): Set<string> {
    return new Set([...this.byName.keys(), ...this.reserved]);
  }

  settled(notice: ChildSettledNotice): void {
    const child = this.byName.get(notice.name);
    if (child) child.status = notice.outcome === "failed" ? "error" : notice.outcome === "needs_permission" ? "running" : "idle";
    for (const waiter of this.waiters) waiter(notice);
  }

  running(): number {
    let count = 0;
    for (const child of this.byName.values()) if (child.status === "running") count++;
    return count;
  }

  /** Resolves with the next child notice, or undefined after `timeoutMs`. */
  next(timeoutMs: number, signal: AbortSignal): Promise<ChildSettledNotice | undefined> {
    return new Promise((resolve) => {
      const done = (notice: ChildSettledNotice | undefined) => {
        clearTimeout(timer);
        this.waiters.delete(done);
        signal.removeEventListener("abort", abort);
        resolve(notice);
      };
      const abort = () => done(undefined);
      const timer = setTimeout(() => done(undefined), timeoutMs);
      this.waiters.add(done);
      signal.addEventListener("abort", abort, { once: true });
    });
  }
}

/** A unique child name from the model's name or the task description. */
export function childName(requested: string | undefined, description: string, taken: Set<string>): string {
  if (requested !== undefined) {
    if (!NAME.test(requested))
      throw new Error(`Invalid subagent name "${requested}": use 1-32 lowercase letters, digits, or hyphens, starting with a letter.`);
    if (requested === PARENT_AGENT_NAME || taken.has(requested)) throw new Error(`A subagent named "${requested}" already exists.`);
    return requested;
  }
  const base =
    description
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, "-")
      .replace(/^[^a-z]+/u, "")
      .replace(/-+$/u, "")
      .slice(0, 28)
      .replace(/-+$/u, "") || "agent";
  let name = base;
  for (let n = 2; taken.has(name) || name === PARENT_AGENT_NAME; n++) name = `${base}-${n}`.slice(0, 32);
  return name;
}

export interface SubagentToolsOptions {
  readonly channel: HostChannel;
  readonly children: ChildDirectory;
  readonly context: HarnessSessionContext;
  readonly cwd: string;
  /** The Model Routers when the agent started (ADR 35), listed for the `subagent` tool. */
  readonly routers?: ReadonlyArray<{ id: string; name: string }>;
}

/** How the `subagent` tool names Model Routers, so the model can choose one for a subagent. */
export function routerHint(routers: ReadonlyArray<{ id: string; name: string }> | undefined): string {
  if (!routers?.length) return "";
  const list = routers.map((router) => `${router.id} (${JSON.stringify(router.name)})`).join(", ");
  return ` To use a Model Router, which switches between several Routes as their quotas run out, give provider "${ROUTER_PROVIDER}" and the Router's ID as model. Model Routers: ${list}.`;
}

interface ProfileParameter {
  readonly profile: { readonly type: "string"; readonly enum: string[]; readonly description: string };
}

/** The `subagent` tool's `profile` parameter; absent while `default` is the only Harness profile (ADR 65). */
export function profileParameter(choices: readonly ProfileChoice[] | undefined): ProfileParameter {
  // The tool's arguments are typed from its parameters, so one left out keeps its type.
  if (choices === undefined || choices.length < 2) return {} as ProfileParameter;
  const list = choices.map(({ name, description }) => (description === "" ? JSON.stringify(name) : `${JSON.stringify(name)} (${description})`)).join("; ");
  return {
    profile: {
      type: "string",
      enum: choices.map(({ name }) => name),
      description: `Harness profile for the subagent, which decides its plugins, Skills, and instructions: ${list}. Yours when omitted.`,
    },
  };
}

/**
 * dsh's subagent tools with their names and parameters (ADR 4, ADR 9), backed by Paseo child
 * agents on the paseo-harness Provider (ADR 6). Registered on one agent's context.
 */
export function registerSubagentTools(agentCtx: Context, options: SubagentToolsOptions): () => void {
  const { channel, children, context } = options;
  const removers: Array<() => void> = [];
  const canCreate = context.agentId !== undefined && context.depth < context.limits.maxDepth;
  const modeIds = MODES.map((mode) => mode.id);
  const profiles = context.profile?.choices;

  if (canCreate)
    removers.push(
      agentCtx.tools.register(
        defineTool({
          name: "subagent",
          description:
            "Start a background subagent: another paseo-harness agent in Paseo that works on a self-contained task while you continue. It immediately returns the subagent's name. When the subagent finishes, its completion notice, including its final answer, is delivered to you as a new message, so end your turn instead of sleeping or polling. Start independent subagents together in one message. Give each a complete prompt: it does not see this conversation.",
          parameters: {
            description: { type: "string", required: true, description: "A short (3-8 word) label for the task." },
            prompt: { type: "string", required: true, description: "The complete task for the subagent." },
            name: {
              type: "string",
              description: "Optional name for the subagent: 1-32 lowercase letters, digits, or hyphens. Derived from the description when omitted.",
            },
            cwd: { type: "string", description: "Absolute working directory. Yours when omitted." },
            provider: { type: "string", description: "dsh LLM provider of the Route to use, such as deepseek-official. Yours when omitted." },
            model: { type: "string", description: `Model of the Route to use, such as deepseek-flash. Yours when omitted.${routerHint(options.routers)}` },
            reasoning_effort: { type: "string", description: "Reasoning effort for the subagent's model. Yours when omitted." },
            mode: {
              type: "string",
              enum: modeIds,
              description: `Permission mode for the subagent: ${MODES.map((m) => `${m.id} (${m.mode.description})`).join("; ")}. Yours when omitted.`,
            },
            ...profileParameter(profiles),
          },
          output: {
            schema: {
              type: "object",
              additionalProperties: false,
              properties: { kind: { type: "string", required: true }, name: { type: "string", required: true } },
            },
            render: (_args, value) => [{ type: "text", text: `started subagent ${value.name}` }],
          },
          async execute(args) {
            if (children.running() >= context.limits.maxActiveChildren)
              throw new Error(
                `${children.running()} subagents are already running; wait for one to finish (limit ${context.limits.maxActiveChildren}).`,
              );
            if (args.mode !== undefined && modeById(args.mode) === undefined) throw new Error(`Unknown mode ${args.mode}`);
            if ((args.provider === undefined) !== (args.model === undefined))
              throw new Error("Give both provider and model to choose a Route, or neither.");
            const profile = args.profile === undefined ? undefined : profiles?.find((choice) => choice.name === args.profile);
            if (args.profile !== undefined && profile === undefined) throw new Error(`Unknown Harness profile ${args.profile}`);
            const name = children.reserve(args.name, args.description);
            const child = await channel.request("child.create", {
              name,
              description: args.description,
              prompt: args.prompt,
              ...(args.cwd ? { cwd: args.cwd } : {}),
              ...(args.provider && args.model ? { model: routeId({ provider: args.provider, model: args.model }) } : {}),
              ...(args.reasoning_effort ? { thinkingOption: args.reasoning_effort } : {}),
              ...(args.mode ? { mode: modeById(args.mode)!.id } : {}),
              ...(profile ? { profile: profile.id } : {}),
              limits: context.limits,
            }).finally(() => children.release(name));
            children.remember(child);
            return { kind: "activation", name: child.name };
          },
        }),
      ),
    );

  removers.push(
    agentCtx.tools.register(
      defineTool({
        name: "send_message",
        description: `Send a message to one of your subagents by name. A running subagent reads it at its next step; a finished one starts working again and sends a new completion notice.${context.childName ? ` Use agent "${PARENT_AGENT_NAME}" to message the agent that created you.` : ""}`,
        parameters: {
          agent: { type: "string", required: true, description: "The subagent's name." },
          message: { type: "string", required: true, description: "The message to deliver." },
        },
        output: {
          schema: { type: "object", additionalProperties: false, properties: { delivered: { type: "boolean", required: true } } },
          render: (args) => [{ type: "text", text: `message delivered to agent ${args.agent}` }],
        },
        async execute(args) {
          if (args.agent === PARENT_AGENT_NAME && context.childName !== undefined) {
            await channel.request("parent.send", { message: args.message });
            return { delivered: true };
          }
          const child = await resolveChild(channel, children, args.agent);
          await channel.request("child.send", { childId: child.id, message: args.message });
          child.status = "running";
          return { delivered: true };
        },
      }),
    ),
    agentCtx.tools.register(
      defineTool({
        name: "interrupt_agent",
        description: "Stop a subagent's current work. It keeps its conversation and can receive more messages.",
        parameters: { agent: { type: "string", required: true, description: "The subagent's name." } },
        output: {
          schema: { type: "object", additionalProperties: false, properties: { accepted: { type: "boolean", required: true } } },
          render: (args) => [{ type: "text", text: `interrupt requested for agent ${args.agent}` }],
        },
        async execute(args) {
          const child = await resolveChild(channel, children, args.agent);
          await channel.request("child.interrupt", { childId: child.id });
          return { accepted: true };
        },
      }),
    ),
    agentCtx.tools.register(
      defineTool({
        name: "list_agents",
        description: "List your subagents and theirs, with their status.",
        parameters: {},
        output: {
          schema: {
            type: "object",
            additionalProperties: false,
            properties: {
              agents: {
                type: "array",
                required: true,
                items: {
                  type: "object",
                  additionalProperties: false,
                  properties: {
                    name: { type: "string", required: true },
                    status: { type: "string", required: true },
                    description: { type: "string" },
                    parent: { type: "string" },
                  },
                },
              },
            },
          },
          render: (_args, value) => [
            {
              type: "text",
              text:
                value.agents.length === 0
                  ? "(no subagents)"
                  : value.agents
                      .map((agent) => `${agent.name} [${agent.status}]${agent.description ? ` — ${agent.description}` : ""}${agent.parent ? ` parent=${agent.parent}` : ""}`)
                      .join("\n"),
            },
          ],
        },
        async execute() {
          const { children: listed } = await channel.request("child.list", { scope: "descendants" });
          const namesById = new Map(listed.map((child) => [child.id, child.name]));
          for (const child of listed) if (child.parentId === context.agentId) children.remember(child);
          return {
            agents: listed.map((child) => ({
              name: child.parentId === context.agentId ? child.name : `${namesById.get(child.parentId ?? "") ?? "?"}/${child.name}`,
              status: child.status === "running" ? "running" : "inactive",
              description: child.label,
              ...(child.parentId && child.parentId !== context.agentId ? { parent: namesById.get(child.parentId) ?? child.parentId } : {}),
            })),
          };
        },
      }),
    ),
    agentCtx.tools.register(
      defineTool({
        name: "wait_agent",
        description:
          "Wait until one of your subagents finishes or needs attention, or until the timeout passes. Prefer ending your turn: completion notices arrive as new messages on their own.",
        parameters: {
          timeout_ms: { type: "number", description: "How long to wait, from 10000 to 3600000 milliseconds. Defaults to 30000." },
        },
        output: {
          schema: { type: "object", additionalProperties: false, properties: { timedOut: { type: "boolean", required: true } } },
          render: (_args, value) => [{ type: "text", text: value.timedOut ? "no subagent finished before the timeout" : "a subagent finished" }],
        },
        async execute(args, exec) {
          const timeout = Math.min(Math.max(args.timeout_ms ?? 30_000, 10_000), 3_600_000);
          const notice = await children.next(timeout, exec.signal);
          return { timedOut: notice === undefined };
        },
      }),
    ),
  );
  return () => {
    for (const remove of removers) remove();
  };
}

async function resolveChild(channel: HostChannel, children: ChildDirectory, name: string): Promise<ChildSummary> {
  const known = children.get(name);
  if (known) return known;
  const { children: listed } = await channel.request("child.list", { scope: "children" });
  for (const child of listed) children.remember(child);
  const found = children.get(name);
  if (!found) throw new Error(`No subagent named "${name}". Call list_agents to see your subagents.`);
  return found;
}

/** The message a parent receives when one of its `subagent` children settles. */
export function settledNoticeText(notice: ChildSettledNotice): string {
  switch (notice.outcome) {
    case "finished":
      return [
        `Background subagent ${notice.name} finished. It will do no further work unless you send it more with send_message.`,
        notice.message ? `Its closing message:\n${notice.message}` : "It left no closing message.",
      ].join("\n");
    case "canceled":
      return `Background subagent ${notice.name} was interrupted.${notice.message ? ` Its last message:\n${notice.message}` : ""}`;
    case "failed":
      return `Background subagent ${notice.name} failed: ${notice.error ?? "unknown error"}`;
    case "needs_permission":
      return `Background subagent ${notice.name} is waiting for the user to answer a permission request in Paseo.`;
  }
}
