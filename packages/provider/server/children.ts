import type { ProviderMcpServerConfig } from "@getpaseo/plugin/server/provider";
import {
  CHILD_LABELS,
  PROVIDER_ID,
  type ChildCreateParams,
  type ChildSettledNotice,
  type ChildSummary,
  type HarnessSessionContext,
} from "./protocol.js";
import { errorMessage, HarnessError } from "./errors.js";
import { callMcpTool } from "./mcp-call.js";
import type { PaseoAgentHandle, PaseoApiHolder } from "./paseo-api.js";
import { PROFILE_OPTION } from "../shared/profile-rules.js";

/** The parent session as the child-agent service needs it. */
export interface ChildParent {
  readonly context: HarnessSessionContext;
  readonly cwd: string;
  /** The parent's current selections, used when the child does not name its own. */
  readonly defaults: { model?: string; mode?: string; thinkingOption?: string };
  /** Paseo's MCP server for the parent, used to cancel a child's turn. */
  readonly paseoMcp?: ProviderMcpServerConfig;
}

interface TrackedChild {
  readonly handle: PaseoAgentHandle;
  readonly parentId: string;
  readonly name: string;
  readonly label: string;
  readonly depth: number;
  status: ChildSummary["status"];
  /** Bumped by each prompt so only the latest wait reports. */
  generation: number;
  interrupted: boolean;
}

const WAIT_SLICE_MS = 30 * 60_000;

/**
 * Paseo child agents created with the harness's `subagent` tool (ADR 6, ADR 9). Each child runs on
 * the `paseo-harness` Provider, is recorded as a child of the calling agent, and reports back to
 * the parent's session through `notify` when its turn ends.
 */
export class ChildAgents {
  private readonly children = new Map<string, TrackedChild>();

  constructor(
    private readonly api: PaseoApiHolder,
    private readonly notify: (parentAgentId: string, notice: ChildSettledNotice) => void,
  ) {}

  /** The agent at the top of a tree of `subagent` children: an agent that is not one of them. */
  private mainAgentOf(agentId: string): string {
    let current = agentId;
    for (let hops = 0; hops < 64; hops++) {
      const parent = this.children.get(current)?.parentId;
      if (parent === undefined) return current;
      current = parent;
    }
    return current;
  }

  async create(parent: ChildParent, params: ChildCreateParams): Promise<ChildSummary> {
    const parentId = requireAgent(parent.context);
    // dsh's subagent settings in the parent's session, as the Bundle reports them (ADR 23).
    const limits = params.limits ?? parent.context.limits;
    const depth = parent.context.depth + 1;
    if (depth > limits.maxDepth)
      throw new HarnessError(
        "SUBAGENT_DEPTH",
        limits.maxDepth === 0
          ? "Subagents are turned off in dsh's Subagent settings."
          : `This agent is already at the subagent depth limit (${limits.maxDepth}); it cannot create subagents.`,
      );
    // As in dsh, the limit counts every running subagent under the same main agent, at any depth.
    const root = this.mainAgentOf(parentId);
    const active = [...this.children.values()].filter((child) => child.status === "running" && this.mainAgentOf(child.parentId) === root).length;
    if (active >= limits.maxActiveChildren)
      throw new HarnessError(
        "SUBAGENT_LIMIT",
        `${active} subagents are already running under this main agent; wait for one to finish (limit ${limits.maxActiveChildren}).`,
      );
    const model = params.model ?? parent.defaults.model;
    if (model === undefined)
      throw new HarnessError("SUBAGENT_NO_MODEL", "This session has no model yet, so the subagent's model is unknown. Name a provider and model.");
    const mode = params.mode ?? parent.defaults.mode;
    const thinkingOption = params.thinkingOption ?? parent.defaults.thinkingOption;
    // Named even when it is the parent's, so that the project's default never applies to a subagent (ADR 65).
    const profile = params.profile ?? parent.context.profile?.id;
    const label = params.description.trim().slice(0, 60) || params.name;
    const handle = await this.api.get().agents.create({
      config: {
        provider: `${PROVIDER_ID}/${model}`,
        ...(mode ? { modeId: mode } : {}),
        ...(thinkingOption ? { thinkingOptionId: thinkingOption } : {}),
        ...(profile ? { options: { [PROFILE_OPTION]: profile } } : {}),
      },
      cwd: params.cwd ?? parent.cwd,
      parent: parentId,
      title: label,
      prompt: params.prompt,
      labels: { [CHILD_LABELS.parent]: parentId, [CHILD_LABELS.depth]: String(depth), [CHILD_LABELS.name]: params.name },
    });
    const child: TrackedChild = {
      handle,
      parentId,
      name: params.name,
      label,
      depth,
      status: "running",
      generation: 0,
      interrupted: false,
    };
    this.children.set(handle.id, child);
    this.api.rememberLabels(handle.id, { [CHILD_LABELS.parent]: parentId, [CHILD_LABELS.depth]: String(depth), [CHILD_LABELS.name]: params.name });
    this.watch(child);
    return summary(handle.id, child);
  }

  async send(parent: ChildParent, childId: string, message: string): Promise<{ delivered: true }> {
    const child = await this.owned(parent, childId);
    await child.handle.send(message, { activeTurnBehavior: "steer", sourceAgentId: child.parentId });
    child.status = "running";
    child.interrupted = false;
    this.watch(child);
    return { delivered: true };
  }

  async interrupt(parent: ChildParent, childId: string): Promise<{ accepted: true }> {
    const child = await this.owned(parent, childId);
    if (parent.paseoMcp === undefined)
      throw new HarnessError(
        "SUBAGENT_INTERRUPT_UNAVAILABLE",
        "Paseo did not give this session its MCP server, so the subagent cannot be interrupted.",
      );
    child.interrupted = true;
    await callMcpTool(parent.paseoMcp, "cancel_agent", { agentId: childId });
    return { accepted: true };
  }

  async list(parent: ChildParent, scope: "children" | "descendants"): Promise<ChildSummary[]> {
    const root = requireAgent(parent.context);
    const result: ChildSummary[] = [];
    let frontier = [root];
    while (frontier.length > 0) {
      const next: string[] = [];
      for (const parentId of frontier) {
        const listed = await this.api.get().agents.list({
          filter: { labels: { [CHILD_LABELS.parent]: parentId }, includeArchived: false },
        });
        for (const { agent } of listed.entries) {
          const tracked = this.children.get(agent.id);
          result.push({
            id: agent.id,
            name: agent.labels[CHILD_LABELS.name] ?? tracked?.name ?? agent.id,
            label: agent.title ?? tracked?.label ?? agent.id,
            status: tracked?.status ?? statusOf(agent.status),
            parentId,
            depth: Number(agent.labels[CHILD_LABELS.depth] ?? "1"),
          });
          if (scope === "descendants") next.push(agent.id);
        }
      }
      frontier = next;
    }
    return result;
  }

  /** A `subagent` child sends a message to the agent that created it. */
  async sendToParent(child: ChildParent, message: string): Promise<{ delivered: true }> {
    const childId = requireAgent(child.context);
    const parentId = (await this.api.labels(childId))?.[CHILD_LABELS.parent];
    if (parentId === undefined)
      throw new HarnessError("SUBAGENT_NO_PARENT", "This agent was not created by a paseo-harness subagent tool, so it has no parent to message.");
    await this.api
      .get()
      .agents.ref(parentId)
      .send(`Message from subagent ${child.context.childName ?? childId}:\n${message}`, { activeTurnBehavior: "steer", sourceAgentId: childId });
    return { delivered: true };
  }

  /** Archives every `subagent` child of an archived agent, and their children in turn. */
  async archiveChildrenOf(agentId: string): Promise<void> {
    const listed = await this.api.get().agents.list({
      filter: { labels: { [CHILD_LABELS.parent]: agentId }, includeArchived: false },
    });
    for (const { agent } of listed.entries) {
      this.children.delete(agent.id);
      // Paseo reports the child's own archive through the same hook, which archives its children.
      await this.api
        .get()
        .agents.ref(agent.id)
        .archive()
        .catch(() => {});
    }
  }

  /** Whether a parent still waits for any of its `subagent` children. */
  hasRunningChildren(agentId: string | undefined): boolean {
    if (agentId === undefined) return false;
    for (const child of this.children.values())
      if (child.parentId === agentId && child.status === "running") return true;
    return false;
  }

  private async owned(parent: ChildParent, childId: string): Promise<TrackedChild> {
    const parentId = requireAgent(parent.context);
    let child = this.children.get(childId);
    if (child === undefined) {
      // A child from before a plugin restart: adopt it if Paseo records this agent as its parent.
      const handle = this.api.get().agents.ref(childId);
      const refreshed = await handle.refresh().catch(() => null);
      const agent = refreshed?.agent;
      if (agent && agent.labels[CHILD_LABELS.parent] === parentId) {
        child = {
          handle,
          parentId,
          name: agent.labels[CHILD_LABELS.name] ?? childId,
          label: agent.title ?? childId,
          depth: Number(agent.labels[CHILD_LABELS.depth] ?? "1"),
          status: statusOf(agent.status),
          generation: 0,
          interrupted: false,
        };
        this.children.set(childId, child);
      }
    }
    if (child === undefined || child.parentId !== parentId)
      throw new HarnessError("SUBAGENT_NOT_FOUND", `No subagent ${childId} belongs to this agent.`);
    return child;
  }

  private watch(child: TrackedChild): void {
    const generation = ++child.generation;
    void (async () => {
      for (;;) {
        let outcome: Awaited<ReturnType<PaseoAgentHandle["waitForFinish"]>>;
        try {
          outcome = await child.handle.waitForFinish(WAIT_SLICE_MS);
        } catch (error) {
          if (generation !== child.generation) return;
          child.status = "error";
          this.notify(child.parentId, {
            childId: child.handle.id,
            name: child.name,
            label: child.label,
            outcome: "failed",
            error: errorMessage(error),
          });
          return;
        }
        if (generation !== child.generation) return;
        if (outcome.status === "timeout") continue;
        const notice: ChildSettledNotice = {
          childId: child.handle.id,
          name: child.name,
          label: child.label,
          outcome:
            outcome.status === "permission"
              ? "needs_permission"
              : outcome.status === "error"
                ? "failed"
                : child.interrupted
                  ? "canceled"
                  : "finished",
          ...(outcome.lastMessage ? { message: outcome.lastMessage } : {}),
          ...(outcome.error ? { error: outcome.error } : {}),
        };
        child.status = outcome.status === "error" ? "error" : outcome.status === "permission" ? "running" : "idle";
        this.notify(child.parentId, notice);
        return;
      }
    })();
  }
}

function requireAgent(context: HarnessSessionContext): string {
  if (context.agentId === undefined)
    throw new HarnessError(
      "SUBAGENT_NO_PARENT",
      "Paseo did not report which agent owns this session, so it cannot create subagents.",
    );
  return context.agentId;
}

function statusOf(status: string): ChildSummary["status"] {
  if (status === "running" || status === "initializing") return "running";
  if (status === "error") return "error";
  if (status === "closed") return "closed";
  return "idle";
}

const summary = (id: string, child: TrackedChild): ChildSummary => ({
  id,
  name: child.name,
  label: child.label,
  status: child.status,
  parentId: child.parentId,
  depth: child.depth,
});
