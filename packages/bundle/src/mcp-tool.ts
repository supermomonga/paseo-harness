import type { McpToolIdentity } from "@getpaseo/plugin/server/provider";

/**
 * Reads the MCP server and tool out of dsh's `mcp__<server>__<tool>` public tool name.
 * Returns undefined for built-in tools and any other spelling, so callers leave `mcp` unset.
 */
export function mcpToolIdentity(toolName: string): McpToolIdentity | undefined {
  const match = /^mcp__(.+?)__(.+)$/u.exec(toolName);
  if (match === null) return undefined;
  return { server: match[1]!, tool: match[2]! };
}
