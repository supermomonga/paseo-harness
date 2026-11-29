import { describe, expect, test } from "bun:test";
import { callMcpTool } from "./mcp-call.js";

describe("callMcpTool", () => {
  test("initializes, keeps the session id, and reads an SSE tools/call response", async () => {
    const calls: Array<{ body: any; headers: Record<string, string> }> = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      calls.push({ body, headers: init.headers as Record<string, string> });
      if (body.method === "initialize")
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: {} }), { headers: { "content-type": "application/json", "mcp-session-id": "s-1" } });
      if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
      return new Response(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: "ok" }] } })}\n\n`, {
        headers: { "content-type": "text/event-stream" },
      });
    }) as unknown as typeof fetch;
    const result = await callMcpTool({ type: "http", url: "http://x/mcp", headers: { authorization: "Bearer t" } }, "cancel_agent", { agentId: "a" }, { fetch: fetchImpl });
    expect(result).toEqual({ content: [{ type: "text", text: "ok" }] });
    expect(calls.map((call) => call.body.method)).toEqual(["initialize", "notifications/initialized", "tools/call"]);
    expect(calls[2]!.headers["mcp-session-id"]).toBe("s-1");
    expect(calls[2]!.headers.authorization).toBe("Bearer t");
    expect(calls[2]!.body.params).toEqual({ name: "cancel_agent", arguments: { agentId: "a" } });
  });

  test("reports a tool error", async () => {
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      if (!("id" in body)) return new Response(null, { status: 202 });
      const result = body.method === "tools/call" ? { isError: true, content: [{ type: "text", text: "not found" }] } : {};
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }), { headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    await expect(callMcpTool({ type: "http", url: "http://x" }, "cancel_agent", {}, { fetch: fetchImpl })).rejects.toThrow("cancel_agent failed: not found");
  });
});
