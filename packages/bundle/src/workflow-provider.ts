import type { Context } from "@deepseek-ai/cordis";
import type { ContentBlock } from "@deepseek-ai/dsh-llm";
import type { SessionId } from "@deepseek-ai/dsh-session";
import type { SubagentProvider, SubagentResult } from "@deepseek-ai/dsh-subagent";
import type { ChildSettledNotice } from "@supermomonga/paseo-harness-protocol";
import { routeId } from "./catalog.js";
import type { HostChannel } from "./channel.js";
import type { ChildDirectory } from "./subagent-tools.js";

export const PASEO_SUBAGENT_PROVIDER = "paseo";

/** What the provider needs from the open session. */
export interface WorkflowHost {
  readonly children: ChildDirectory;
}

const promptText = (blocks: readonly ContentBlock[]): string =>
  blocks.map((block) => (block.type === "text" ? block.text : "")).filter(Boolean).join("\n\n");

function resultOf(notice: ChildSettledNotice): SubagentResult {
  const output: ContentBlock[] = notice.message ? [{ type: "text", text: notice.message }] : [];
  let structured: unknown;
  if (notice.message) {
    try {
      structured = JSON.parse(notice.message);
    } catch {
      structured = undefined;
    }
  }
  return {
    output,
    stopReason: notice.outcome === "finished" ? "completed" : notice.outcome === "canceled" ? "aborted" : "error",
    ...(structured !== undefined && typeof structured === "object" ? { structured } : {}),
    ...(notice.error ? { diagnostic: notice.error } : {}),
  };
}

/**
 * dsh's subagent provider "paseo": every child dsh asks for, such as a workflow child, is a Paseo
 * child agent on the paseo-harness Provider, created through the host (ADR 6, ADR 7). The child's
 * completion resolves the run instead of being delivered to the model as a notice.
 */
export function registerPaseoSubagentProvider(ctx: Context, channel: HostChannel, host: () => WorkflowHost | undefined): () => void {
  const provider: SubagentProvider = {
    name: PASEO_SUBAGENT_PROVIDER,
    capabilities: { agentOptions: true, agentPreset: false, outputSchema: true, depthLimit: false },
    inheritsParentContext: false,
    async start(request) {
      const session = host();
      if (session === undefined) throw new Error("No Paseo session is open, so no child agent can be created.");
      request.signal.throwIfAborted();
      const label = request.label?.trim() || "workflow child";
      const name = session.children.reserve(undefined, label);
      const options = request.agentOptions;
      const child = await channel.request("child.create", {
        name,
        description: label,
        prompt: promptText(request.prompt),
        cwd: request.cwd,
        ...(options?.provider && options.model ? { model: routeId({ provider: options.provider, model: options.model }) } : {}),
        ...(options?.reasoningEffort ? { thinkingOption: String(options.reasoningEffort) } : {}),
        ...(request.outputSchema ? { outputSchema: request.outputSchema as unknown as Record<string, unknown> } : {}),
      }).finally(() => session.children.release(name));
      session.children.remember(child);
      const result = session.children.claim(child.id).then(resultOf);
      let settled = false;
      void result.finally(() => {
        settled = true;
      });
      const interrupt = () => {
        if (!settled) void channel.request("child.interrupt", { childId: child.id }).catch(() => {});
      };
      request.signal.addEventListener("abort", interrupt, { once: true });
      return {
        id: child.id as SessionId,
        result,
        async dispose() {
          request.signal.removeEventListener("abort", interrupt);
          interrupt();
        },
      };
    },
  };
  return ctx.subagents.registerProvider(provider);
}
