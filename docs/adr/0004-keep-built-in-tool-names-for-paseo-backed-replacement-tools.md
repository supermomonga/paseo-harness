---
number: 4
title: Keep built-in tool names for Paseo-backed replacement tools
status: accepted
date: 2026-11-29
links:
- target: 3
  kind: amends
- target: 8
  kind: amendedby
- target: 9
  kind: amendedby
---

# Keep built-in tool names for Paseo-backed replacement tools

## Context and Problem Statement

ADR 3 disables dsh built-in tools that have a Paseo equivalent and left open how their replacements are named. The first case is dsh's subagent family (`subagent`, `send_message`, `interrupt_agent`, `list_agents`). Paseo's `paseo` MCP server offers the equivalent agent tools (`create_agent`, `send_agent_prompt`, `cancel_agent`, `list_agents`, and others), which dsh would expose as `mcp__paseo__…`.

Should the replacement simply be Paseo's MCP tools, or native Bundle tools that keep the built-in names?

## Decision Drivers

* dsh's own system prompt and other dsh plugins are expected to describe work in terms of the built-in tool names. This is still being checked against dsh's source.
* Depending on the system prompt, a model may favor built-in tools over MCP tools.
* There should still be one tool per job (ADR 3).

## Considered Options

* Native Bundle tools that keep the built-in names and parameters, backed by Paseo
* Paseo's MCP tools as the replacement, with no Bundle code

## Decision Outcome

Chosen option: "Native Bundle tools that keep the built-in names and parameters, backed by Paseo", because the rest of dsh keeps working with the tool names it already knows, and the model treats the replacements as first-class tools.

* A replacement tool keeps the built-in tool's name and parameters. Its implementation uses Paseo instead of dsh internals; for example, `subagent` creates a Paseo-managed child agent.
* Paseo MCP tools that duplicate a replacement tool (for example, `mcp__paseo__create_agent` next to `subagent`) are hidden from the model, so there is still one tool per job.
* How a replacement tool calls Paseo (through the forwarded MCP server, the daemon directly, or the Provider Plugin) is decided separately.

### Consequences

* Good, because prompt text and tool descriptions that refer to built-in tool names stay valid.
* Good, because the model sees replacements as ordinary dsh tools rather than MCP tools.
* Bad, because the Bundle carries replacement tool code, and that code must keep dsh's semantics (for example, an asynchronous child id and a completion notice to the parent) on top of Paseo's.
* Bad, because the Bundle must filter duplicate tools out of the forwarded MCP servers.
* Bad, because Paseo skills that mention Paseo's own tool names (for example, `create_agent`) do not match the tools the model sees.

### Confirmation

During implementation, verify that the model sees `subagent` and not `mcp__paseo__create_agent`, and that a child created through `subagent` appears in Paseo as a child of the calling agent.

## Pros and Cons of the Options

### Native Bundle tools that keep the built-in names and parameters, backed by Paseo

* Good, because the names stay consistent with dsh's prompts and plugins.
* Bad, because the Bundle implements and maintains each replacement.

### Paseo's MCP tools as the replacement, with no Bundle code

* Good, because there is no Bundle code, and the names match Paseo's skills.
* Bad, because dsh's prompts would refer to tools that no longer exist.
* Bad, because the model may give MCP tools lower priority than built-in tools.

## More Information

Amends ADR 3: replacement tools are native Bundle tools that keep the built-in names, rather than Paseo's MCP tools.
