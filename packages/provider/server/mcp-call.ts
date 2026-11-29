import type { ProviderMcpServerConfig } from "@getpaseo/plugin/server/provider";
import { HarnessError } from "./errors.js";

const PROTOCOL_VERSION = "2025-06-18";

/**
 * Calls one tool on a streamable HTTP MCP server. Used only for Paseo's `cancel_agent`, which the
 * plugin API does not offer (ADR 7).
 */
export async function callMcpTool(
  server: ProviderMcpServerConfig,
  tool: string,
  args: Record<string, unknown>,
  options: { signal?: AbortSignal; fetch?: typeof fetch } = {},
): Promise<unknown> {
  if (server.type !== "http")
    throw new HarnessError("MCP_UNSUPPORTED", `The ${tool} call needs an HTTP MCP server`);
  const fetchImpl = options.fetch ?? fetch;
  let sessionId: string | undefined;
  let nextId = 1;
  const post = async (body: Record<string, unknown>): Promise<unknown> => {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": PROTOCOL_VERSION,
      ...(server.headers ?? {}),
    };
    if (sessionId !== undefined) headers["mcp-session-id"] = sessionId;
    const response = await fetchImpl(server.url, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", ...body }),
      signal: options.signal,
    });
    sessionId = response.headers.get("mcp-session-id") ?? sessionId;
    if (!("id" in body)) return undefined;
    if (!response.ok)
      throw new HarnessError("MCP_HTTP_ERROR", `Paseo's MCP server answered ${tool} with HTTP ${response.status}`);
    const message = await readJsonRpc(response, body.id as number);
    if (message.error)
      throw new HarnessError("MCP_ERROR", `Paseo's MCP server rejected ${tool}: ${message.error.message}`);
    return message.result;
  };
  await post({
    id: nextId++,
    method: "initialize",
    params: {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "paseo-harness", version: "1" },
    },
  });
  await post({ method: "notifications/initialized" });
  const result = (await post({ id: nextId++, method: "tools/call", params: { name: tool, arguments: args } })) as {
    isError?: boolean;
    content?: Array<{ type: string; text?: string }>;
  };
  if (result?.isError) {
    const text = result.content?.find((part) => part.type === "text")?.text ?? "unknown error";
    throw new HarnessError("MCP_TOOL_ERROR", `${tool} failed: ${text}`);
  }
  return result;
}

interface JsonRpcMessage {
  id?: number | string;
  result?: unknown;
  error?: { code: number; message: string };
}

async function readJsonRpc(response: Response, id: number): Promise<JsonRpcMessage> {
  const type = response.headers.get("content-type") ?? "";
  const text = await response.text();
  if (type.includes("text/event-stream")) {
    for (const block of text.split(/\r?\n\r?\n/u)) {
      const data = block
        .split(/\r?\n/u)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n");
      if (data === "") continue;
      const message = JSON.parse(data) as JsonRpcMessage;
      if (message.id === id) return message;
    }
    throw new HarnessError("MCP_NO_RESPONSE", "Paseo's MCP server sent no response");
  }
  return JSON.parse(text) as JsonRpcMessage;
}
