---
number: 3
title: Provide Paseo features through forwarded MCP servers and disable overlapping built-in tools
status: accepted
date: 2026-11-29
links:
- target: 4
  kind: amendedby
---

# Provide Paseo features through forwarded MCP servers and disable overlapping built-in tools

## Context and Problem Statement

The Bundle should replace dsh built-in tools that have a Paseo equivalent (for example, `subagent`) with Paseo-backed tools, and should make Paseo features that dsh lacks available as tools by default.

When Paseo opens a session, it passes MCP server entries to the Provider in `ProviderSessionConfig.mcpServers`. These include the `paseo` server (agents, workspaces, terminals, schedules, browser, and tools contributed by other Paseo plugins such as `mail_*`), and plugins may add further servers (for example, `paseo_canvas`). Plugin providers report `supportsNativePaseoTools: false`, so Paseo tools reach them only through MCP. dsh includes an MCP client that supports streamable HTTP with headers and names tools `mcp__<server>__<tool>`.

dsh's built-in `subagent`, `subagent_fork`, `send_message`, `interrupt_agent`, and `list_agents` tools overlap with Paseo's agent tools. Child agents they create run inside the dsh process, where Paseo cannot track them.

How should the Bundle provide Paseo features, and what happens to built-in tools that overlap with them?

## Decision Drivers

* Cover Paseo features, including those contributed by other Paseo plugins, without reimplementing them.
* Follow Paseo updates cheaply.
* The model should not have to choose between two tools for the same job.
* No child agent should run where Paseo cannot track it.

## Considered Options

* Forward Paseo's MCP servers into dsh, write native tools only for gaps, and disable overlapping built-in tools
* Reimplement every Paseo feature as a native Bundle tool on top of the Paseo SDK
* Keep the built-in tools next to Paseo tools and let the model choose

## Decision Outcome

Chosen option: "Forward Paseo's MCP servers into dsh, write native tools only for gaps, and disable overlapping built-in tools", because it covers every Paseo feature, including other plugins' tools, with the least code, while keeping one tool per job.

* The Bundle connects dsh to the MCP servers that Paseo passes when a session opens.
* Built-in tools that have a Paseo equivalent are disabled, so the model sees only the Paseo version.
* The Bundle implements native tools only where MCP falls short: tools that need dsh internals, and tools that use Paseo's permission request flow (for example, asking the user a question).

Which built-in tools count as overlapping, and how replacement tools are named, are decided separately.

### Consequences

* Good, because tools from other Paseo plugins appear without any change to the Bundle.
* Good, because the model sees one tool per job, and every child agent is a Paseo agent.
* Bad, because tool names and descriptions come from Paseo's MCP servers (`mcp__paseo__…`) rather than being designed for dsh.
* Bad, because the available features depend on Paseo's MCP settings (`daemon.mcp.injectIntoAgents`, `agents.providers.<id>.paseoTools`); with injection turned off, the Paseo features disappear.
* Bad, because the Bundle must connect MCP servers per session, from configuration it only learns when the session opens.

### Confirmation

During implementation, verify that a session lists the forwarded Paseo tools, including a tool contributed by another Paseo plugin, and that no disabled built-in tool is visible to the model.

## Pros and Cons of the Options

### Forward Paseo's MCP servers into dsh, write native tools only for gaps, and disable overlapping built-in tools

* Good, because it covers all Paseo tools, including future ones and other plugins' tools.
* Good, because the Bundle carries little tool code.
* Bad, because the project does not control the names or descriptions of most tools.

### Reimplement every Paseo feature as a native Bundle tool on top of the Paseo SDK

* Good, because names, parameters, and descriptions can be designed for dsh.
* Bad, because tools contributed by other Paseo plugins are missing.
* Bad, because every Paseo change must be followed by hand.

### Keep the built-in tools next to Paseo tools and let the model choose

* Good, because nothing needs to be disabled.
* Bad, because the model has to pick between two tools for the same job.
* Bad, because built-in subagents run where Paseo cannot track them.

## More Information

Facts come from dsh 0.2.2-rc.1 and the locally installed Paseo 0.17.3. Related: ADR 2 decides the channel between Paseo and dsh.
