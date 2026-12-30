import { randomUUID } from "node:crypto";
import type { Context } from "@deepseek-ai/cordis";
import type { Agent } from "@deepseek-ai/dsh-agent";
import type { AskUserQuestionAnswer, AskUserQuestionItem } from "@deepseek-ai/dsh-user-questions";
import { UserQuestionError } from "@deepseek-ai/dsh-user-questions";
import type { JsonValue } from "@getpaseo/protocol/agent-types";
import type {
  ProviderPermissionRequest,
  ProviderPermissionResponse,
  ProviderToolPolicy,
} from "@getpaseo/plugin/server/provider";
import type { HostChannel } from "./channel.js";
import { mcpToolIdentity } from "./mcp-tool.js";
import { BUILT_IN_TOOLS, READ_ONLY_TOOLS, type ModeDefinition } from "./modes.js";
import { toolDetail } from "./tool-detail.js";

const ALLOW_ONCE = "allow_once";
const ALLOW_SESSION = "allow_session";
const DENY = "deny";

type Args = Record<string, unknown>;

/** What "allow for this session" remembers: the exact command for shells, the tool otherwise. */
export function allowKey(toolName: string, args: Args): string {
  if ((toolName === "bash" || toolName === "pwsh") && typeof args.command === "string") return `${toolName}\u0000${args.command}`;
  return toolName;
}

function toJsonRecord(value: Args): Record<string, JsonValue> {
  try {
    return JSON.parse(JSON.stringify(value)) as Record<string, JsonValue>;
  } catch {
    return {};
  }
}

/**
 * What a permission request says the tool is about to do: the model's own description of a shell
 * command, otherwise the reason dsh gave. dsh's generic "Run <tool>" reason adds nothing to the card.
 */
export function permissionDescription(toolName: string, args: Args, reason: string | undefined): string | undefined {
  const description = typeof args.description === "string" && args.description.trim() !== "" ? args.description.trim() : undefined;
  // dsh's own reason for asking, such as leaving the sandbox or an Auto review rejection, comes first.
  const why = reason === undefined || reason === `Run ${toolName}` ? undefined : reason;
  if (why !== undefined && description !== undefined) return `${why}\n${description}`;
  return why ?? description;
}

/** Whether Paseo's MCP tool policy preapproves this tool by its server and tool name. */
export function isPreapprovedMcpTool(toolName: string, toolPolicy: ProviderToolPolicy | undefined): boolean {
  const mcp = mcpToolIdentity(toolName);
  if (mcp === undefined) return false;
  return (toolPolicy?.preapproved ?? []).some(
    (entry) => entry.kind === "mcp" && entry.server === mcp.server && entry.tool === mcp.tool,
  );
}

/** Whether a tool came with a dsh plugin the user added: neither built in nor from one of Paseo's MCP servers. */
export function isAddedTool(toolName: string, mcpServers: ReadonlySet<string>): boolean {
  if (BUILT_IN_TOOLS.has(toolName)) return false;
  const mcp = mcpToolIdentity(toolName);
  return mcp === undefined || !mcpServers.has(mcp.server);
}

export interface PermissionState {
  /** Keys from {@link allowKey} the user allowed for the rest of the session. Saved with the session. */
  readonly allowed: Set<string>;
}

export interface PermissionsOptions {
  readonly sessionId: string;
  readonly channel: HostChannel;
  readonly state: PermissionState;
  readonly mode: () => ModeDefinition;
  readonly toolPolicy: ProviderToolPolicy | undefined;
  /** The names of the MCP servers Paseo gave the session. */
  readonly mcpServers: ReadonlySet<string>;
  /** Called after the allowed set changes, so the session can save it. */
  readonly persist: () => void;
}

/**
 * Connects dsh's tool confirmation, approvals, and questions to Paseo's permission requests for one
 * agent. The Ask mode confirms every tool that is not read-only (dsh itself asks only to
 * leave the sandbox), and "allow for this session" answers later requests without asking.
 */
export class Permissions {
  private readonly pending = new Map<string, (response: ProviderPermissionResponse) => void>();
  private readonly argsByCall = new Map<string, Args>();

  constructor(private readonly options: PermissionsOptions) {}

  get pendingCount(): number {
    return this.pending.size;
  }

  /** Registers the listeners on the agent's own context. */
  attach(agentCtx: Context, agent: Agent): () => void {
    const disposers = [
      agentCtx.on("tools/pre-execute", async (exec, next) => {
        const decision = await next();
        if (decision.kind !== "allow") return decision;
        const args = (exec.arguments ?? {}) as Args;
        this.argsByCall.set(String(exec.callId), args);
        const mode = this.options.mode();
        const confirm = mode.confirmTools || (mode.confirmAddedTools === true && isAddedTool(exec.name, this.options.mcpServers));
        if (!confirm || this.skipsConfirmation(exec.name, args)) return decision;
        return { kind: "ask", reason: `Run ${exec.name}` };
      }),
      agentCtx.on("approval/request", async (request, next) => {
        if (request.agent !== agent) return next();
        const args = (request.callId ? this.argsByCall.get(String(request.callId)) : undefined) ?? {};
        if (this.options.state.allowed.has(allowKey(request.toolName, args))) return "allowed-once";
        const description = permissionDescription(request.toolName, args, request.displayReason?.en ?? request.reason);
        const mcp = mcpToolIdentity(request.toolName);
        const response = await this.ask(
          {
            id: randomUUID(),
            name: request.toolName,
            ...(mcp !== undefined ? { mcp } : {}),
            kind: "tool",
            title: request.toolName,
            ...(description !== undefined ? { description } : {}),
            input: toJsonRecord(args),
            detail: toolDetail(request.toolName, args),
            actions: [
              { id: ALLOW_ONCE, label: "Allow once", behavior: "allow", variant: "primary" },
              { id: ALLOW_SESSION, label: "Allow for this session", behavior: "allow", variant: "secondary" },
              { id: DENY, label: "Deny", behavior: "deny", variant: "danger" },
            ],
          },
          request.signal,
        );
        if (response === undefined) return "cancelled";
        if (response.behavior === "deny") {
          if (response.interrupt) agent.cancel({ kind: "user" });
          return "rejected";
        }
        if (response.selectedActionId === ALLOW_SESSION) {
          this.options.state.allowed.add(allowKey(request.toolName, args));
          this.options.persist();
        }
        return "allowed-once";
      }),
      agentCtx.on("user-questions/request", async (request, next) => {
        if (request.agent !== undefined && request.agent !== agent) return next();
        return this.answerQuestions(request.questions, request.signal);
      }),
    ];
    return () => {
      for (const dispose of disposers) dispose();
    };
  }

  /** Delivers Paseo's answer to a permission request. */
  respond(permissionId: string, response: ProviderPermissionResponse): void {
    const resolve = this.pending.get(permissionId);
    if (resolve === undefined) return;
    this.pending.delete(permissionId);
    resolve(response);
  }

  /** Withdraws every open request, for example when the turn is interrupted. */
  cancelAll(): void {
    for (const [id, resolve] of this.pending) {
      resolve({ behavior: "deny", message: "Canceled" });
      this.options.channel.emit({ type: "session.permission_resolved", sessionId: this.options.sessionId, permissionId: id });
    }
    this.pending.clear();
  }

  private skipsConfirmation(toolName: string, args: Args): boolean {
    if (READ_ONLY_TOOLS.has(toolName)) return true;
    if (this.options.state.allowed.has(allowKey(toolName, args))) return true;
    return isPreapprovedMcpTool(toolName, this.options.toolPolicy);
  }

  private ask(request: ProviderPermissionRequest, signal?: AbortSignal): Promise<ProviderPermissionResponse | undefined> {
    return new Promise((resolve) => {
      const finish = (response: ProviderPermissionResponse | undefined) => {
        signal?.removeEventListener("abort", onAbort);
        resolve(response);
      };
      const onAbort = () => {
        if (!this.pending.delete(request.id)) return;
        this.options.channel.emit({ type: "session.permission_resolved", sessionId: this.options.sessionId, permissionId: request.id });
        finish(undefined);
      };
      if (signal?.aborted) return finish(undefined);
      signal?.addEventListener("abort", onAbort, { once: true });
      this.pending.set(request.id, (response) => {
        this.options.channel.emit({ type: "session.permission_resolved", sessionId: this.options.sessionId, permissionId: request.id });
        finish(response);
      });
      this.options.channel.emit({ type: "session.permission", sessionId: this.options.sessionId, request });
    });
  }

  private async answerQuestions(questions: readonly AskUserQuestionItem[], signal?: AbortSignal): Promise<AskUserQuestionAnswer> {
    const plan = questions.find((question) => question.intent?.kind === "plan-review");
    if (plan && plan.intent?.kind === "plan-review") {
      const response = await this.ask(
        {
          id: randomUUID(),
          name: "exit_plan_mode",
          kind: "plan",
          title: plan.header ?? "Plan review",
          description: plan.question,
          detail: { type: "plan", text: plan.detail ?? "" },
          actions: [
            { id: "approve", label: plan.intent.approve, behavior: "allow", variant: "primary", intent: "implement" },
            { id: "keep", label: "Keep planning", behavior: "deny", variant: "secondary", intent: "dismiss" },
          ],
        },
        signal,
      );
      if (response === undefined) throw new UserQuestionError("The plan review was canceled", "ASK_CANCELLED");
      if (response.behavior === "allow") return { answers: [{ id: plan.id, selected: [plan.intent.approve] }] };
      return {
        answers: [{ id: plan.id, selected: ["Keep planning"], ...(response.message ? { custom: response.message } : {}) }],
      };
    }
    const headers = questions.map((question, index) => question.header?.trim() || `Question ${index + 1}`);
    const response = await this.ask(
      {
        id: randomUUID(),
        name: "ask_user_question",
        kind: "question",
        title: "Question",
        input: {
          questions: questions.map((question, index) => ({
            question: question.detail ? `${question.question}\n\n${question.detail}` : question.question,
            header: headers[index]!,
            options: (question.options ?? []).map((option) => ({
              label: option.label,
              ...(option.description ? { description: option.description } : {}),
            })),
            ...(question.multiSelect ? { multiSelect: true } : {}),
            allowOther: true,
          })),
        },
      },
      signal,
    );
    if (response === undefined || response.behavior === "deny")
      throw new UserQuestionError(response?.message ?? "The user dismissed the question", "ASK_CANCELLED");
    const answers = (response.updatedInput?.answers ?? {}) as Record<string, JsonValue>;
    return {
      answers: questions.map((question, index) => {
        const raw = answers[headers[index]!];
        const values = (Array.isArray(raw) ? raw.map(String) : typeof raw === "string" ? raw.split(",") : [])
          .map((value) => value.trim())
          .filter((value) => value !== "");
        const labels = new Set((question.options ?? []).map((option) => option.label));
        const selected = values.filter((value) => labels.has(value));
        const custom = values.filter((value) => !labels.has(value)).join(", ");
        return { id: question.id, selected, ...(custom ? { custom } : {}) };
      }),
    };
  }
}
