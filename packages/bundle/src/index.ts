import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-agent";
import type {} from "@deepseek-ai/dsh-agent-default-model";
import type {} from "@deepseek-ai/dsh-attachment";
import type {} from "@deepseek-ai/dsh-commands";
import type {} from "@deepseek-ai/dsh-credentials";
import type {} from "@deepseek-ai/dsh-goal";
import type {} from "@deepseek-ai/dsh-jobs";
import type {} from "@deepseek-ai/dsh-llm-pi-ai";
import type {} from "@deepseek-ai/dsh-permission-presets";
import type {} from "@deepseek-ai/dsh-plan-mode";
import type {} from "@deepseek-ai/dsh-skill";
import type {} from "@deepseek-ai/dsh-token-meter";
import type {} from "@deepseek-ai/dsh-user-approval";
import type { ProviderInput } from "@getpaseo/plugin/server/provider";
import { HARNESS_PROTOCOL_VERSION, type HarnessSessionContext } from "../../provider/server/protocol.js";
import packageJson from "../package.json" with { type: "json" };
import { runAdmin } from "./admin.js";
import { buildCatalog, routerServiceOf } from "./catalog.js";
import { HostChannel } from "./channel.js";
import { contextOverflowStream } from "./context-overflow.js";
import { installProviderProxies, markProxyRoute } from "./provider-proxy.js";
import { HarnessSession } from "./session.js";
import type {} from "./startup.js";

export const name = "paseo-harness";
export const inject = [
  "paseoHarnessStartup",
  "agents",
  "llm",
  "sessions",
  "tools",
  "systemPrompt",
  "approval",
  "planMode",
  "commands",
  "skills",
  "attachments",
  "tokenMeter",
  "credentials",
  "agentDefaultModel",
  "permissionPresets",
  "goals",
  "jobs",
  "settings",
];


const SETTLE_TIMEOUT_MS = 5_000;

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The paseo-harness surface: one Paseo session, or one catalog request, over stdio (ADR 2). */
export function apply(ctx: Context): void {
  const channel = new HostChannel();
  let session: HarnessSession | undefined;
  let opening: Promise<void> | undefined;

  const handle = async (input: ProviderInput, context: HarnessSessionContext | undefined): Promise<void> => {
    switch (input.type) {
      case "catalog":
        try {
          channel.emit({ type: "catalog", requestId: input.requestId, catalog: await buildCatalog(ctx, ctx.agentDefaultModel.currentSelection()) });
        } catch (error) {
          channel.emit({ type: "request.failed", requestId: input.requestId, error: { message: errorMessage(error) } });
        }
        return;
      case "session.open": {
        if (session !== undefined || context === undefined) {
          channel.emit({ type: "request.failed", requestId: input.requestId, error: { message: "This process already serves a session" } });
          return;
        }
        const created = new HarnessSession(ctx, channel, input, context);
        session = created;
        opening = created.open().catch((error) => {
          session = undefined;
          channel.emit({ type: "request.failed", requestId: input.requestId, error: { message: errorMessage(error) } });
        });
        await opening;
        return;
      }
      default:
        break;
    }
    await opening;
    if (session === undefined) {
      if ("requestId" in input) channel.emit({ type: "request.failed", requestId: input.requestId, error: { message: "No session is open" } });
      return;
    }
    switch (input.type) {
      case "session.prompt":
        await session.prompt(input.prompt);
        return;
      case "session.interrupt":
        session.interrupt(input.requestId);
        return;
      case "session.permission":
        session.permission(input.permissionId, input.response);
        return;
      case "session.configure":
        await session.configure(input.requestId, input.changes);
        return;
      case "session.can_stop_runtime":
        session.canStopRuntime(input.requestId);
        return;
      case "session.close":
        await session.close(input.requestId);
        return;
      case "session.revert":
        await session.revert(input.requestId, input.token, input.scope);
        return;
      default:
        if ("requestId" in input) channel.emit({ type: "request.completed", requestId: input.requestId });
    }
  };

  channel.onMessage((message) => {
    if (message.type === "input") {
      void handle(message.input, message.context).catch((error) => channel.log("error", errorMessage(error)));
      return;
    }
    if (message.type === "child.settled") void opening?.then(() => session?.childSettled(message.notice));
    // Model Routers (ADR 35): what every agent learned, and the Routers the Model Router tab saved.
    if (message.type === "router.state") routerServiceOf(ctx)?.setShared(message.state);
    if (message.type === "router.config") routerServiceOf(ctx)?.setRouters(message.routers);
    if (message.type === "query")
      void (async () => {
        await opening;
        if (session === undefined) throw new Error("No session is open");
        return session.query(message.query);
      })().then(
        (value) => channel.send({ type: "query.result", id: message.id, result: { ok: true, value } }),
        (error) =>
          channel.send({
            type: "query.result",
            id: message.id,
            result: { ok: false, error: { message: errorMessage(error), ...(typeof error?.code === "string" ? { code: error.code } : {}) } },
          }),
      );
    if (message.type === "admin")
      void runAdmin(ctx, message.action).then(
        (value) => channel.send({ type: "admin.result", id: message.id, result: { ok: true, value } }),
        (error) =>
          channel.send({
            type: "admin.result",
            id: message.id,
            result: { ok: false, error: { message: errorMessage(error), ...(typeof error?.status === "number" ? { code: `HTTP_${error.status}` } : {}) } },
          }),
      );
  });

  // Plugins that apply asynchronously, such as the Command Code route, register model routes that
  // catalog and admin requests read, so ready waits for the plugin tree to settle, within a bound.
  // A model provider's proxy routes its requests through dsh's pi-ai adapter (ADR 26).
  const proxies = installProviderProxies(ctx, (message) => channel.log("warn", message));
  ctx.on("llm-pi-ai/request-headers", (request, _headers, next) => markProxyRoute(request.provider, next()));
  // pi-ai clamps max_tokens from a character estimate; report a silent clamp as a context
  // overflow so dsh's compaction recovery summarizes and retries instead of stopping at one token.
  ctx.on("llm/stream", (options, next) => contextOverflowStream(ctx, options, next));
  const loader = ctx.get("loader") as { await?: () => Promise<void> } | undefined;
  const settled = Promise.all([loader?.await?.().catch(() => undefined), proxies]);
  // A Model Router shares what it learns about its Routes with every agent through the host.
  const connectRouter = () =>
    routerServiceOf(ctx)?.connect({
      block: (block) => channel.send({ type: "router.block", block }),
      reading: (reading) => channel.send({ type: "quota", reading }),
    });
  connectRouter();
  void settled.then(connectRouter);
  void Promise.race([settled, new Promise((resolve) => setTimeout(resolve, SETTLE_TIMEOUT_MS).unref?.())]).then(() =>
    channel.send({ type: "ready", protocol: HARNESS_PROTOCOL_VERSION, bundleVersion: packageJson.version }),
  );
}
