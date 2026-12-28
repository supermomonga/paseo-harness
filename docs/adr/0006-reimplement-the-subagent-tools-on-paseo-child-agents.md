---
number: 6
title: Reimplement the subagent tools on Paseo child agents
status: accepted
date: 2026-11-29
links:
- target: 9
  kind: amendedby
- target: 23
  kind: amendedby
---

# Reimplement the subagent tools on Paseo child agents

## Context and Problem Statement

ADR 4 keeps the names and parameters of dsh's subagent tools (`subagent`, `send_message`, `interrupt_agent`, `list_agents`) and backs them with Paseo child agents. dsh 0.2.2-rc.1 offers two ways to do that.

* **Register a `SubagentProvider`.** dsh's official extension point for out-of-process children (`ctx.subagents.registerProvider`), used by dsh's own codex, claude-code, acp, and dsh-sdk providers. Pointing the built-in `tool-subagent` row at a `paseo` provider keeps the built-in tools, their prompt section, completion notices, interrupts, and depth limits. However, dsh treats out-of-process children as one-shot runs. `send_message` rejects them, `list_agents` omits them, and the `subagent` description switches to "This backend does not accept follow-up messages."
* **Re-register the tools.** Disable the built-in subagent rows and register Bundle tools with the same names and parameters. Every behavior then belongs to the Bundle. The built-in `tool:subagent` prompt section disappears with the built-in tool, and dsh's settlement message builder is not exported, so the Bundle must supply both itself.

Two related built-in tools cannot be backed by a Paseo child as they are. `subagent_fork` exists only as an in-process child that inherits the parent's history. `workflow` uses the in-process `spawn` provider by default.

## Decision Drivers

* Paseo child agents are persistent, and the parent should be able to keep working with them: send follow-ups, list them, and interrupt them.
* Every child agent should be a Paseo agent (ADR 3).
* Paseo can run a child on any of its Providers, not only on this one.

## Considered Options

* Re-register the subagent tools in the Bundle, backed by Paseo child agents
* Register a `paseo` `SubagentProvider` and keep the built-in tools

## Decision Outcome

Chosen option: "Re-register the subagent tools in the Bundle, backed by Paseo child agents", because only this option lets the parent send follow-ups to, list, and interrupt the children it creates.

* The Bundle disables the built-in subagent rows and registers `subagent`, `send_message`, `interrupt_agent`, and `list_agents` with the built-in names and parameters. Each child is a Paseo agent recorded as a child of the calling agent.
* The Bundle provides its own system prompt section and completion notices, adapted from dsh's built-in wording. It delivers each notice through dsh's public agent API, the same way the built-in tools do: as a follow-up when the parent is idle, and as steering while the parent is running.
* `subagent_fork` is disabled.
* `workflow` runs its children on Paseo through a `paseo` `SubagentProvider`. If `workflow` does not work with that provider, it is disabled in v1. (dsh 0.4 removed the `workflow` tool and the `SubagentProvider` API; the Bundle's `paseo` provider and workflow integration were removed with that update.)
* A child may run on any Paseo Provider, not only `paseo-harness`. How the tool parameters express the Provider is decided separately.

### Consequences

* Good, because the parent can send follow-ups to its children, list them, and interrupt them as Paseo agents.
* Good, because no child agent runs where Paseo cannot track it.
* Bad, because the Bundle owns the tool behavior, the prompt section, and the completion notice wording, and must follow upstream changes to them by hand.
* Bad, because the Bundle also maintained a `SubagentProvider` for `workflow`, so two code paths created Paseo children. (Removed in the dsh 0.4 update.)
* Bad, because forking a child from the parent's history is no longer available.

### Confirmation

During implementation, verify that a child created with `subagent` accepts a later `send_message`, appears in `list_agents`, stops on `interrupt_agent`, and sends a completion notice that reaches the parent while it is idle and while it is running.

## Pros and Cons of the Options

### Re-register the subagent tools in the Bundle, backed by Paseo child agents

* Good, because every subagent tool works with Paseo children.
* Good, because the tools can offer Paseo's Providers to children.
* Bad, because the Bundle reimplements the prompt section and completion notices.

### Register a `paseo` `SubagentProvider` and keep the built-in tools

* Good, because dsh's built-in tools, prompt section, completion notices, interrupts, and depth limits stay unchanged with little code.
* Bad, because children are one-shot: the parent cannot send them follow-ups, and `list_agents` does not show them.

## More Information

Facts come from the `dsh-v0.2.2-rc.1` source: the `SubagentProvider` interface in `packages/subagent/subagent/src/types.ts`, the rejection of out-of-process children in `packages/subagent/subagent/src/manager.ts`, and the `tool:subagent` prompt section in `packages/subagent/tool-subagent/src/index.ts`. Related: ADR 4 keeps the tool names, and ADR 7 decides how these tools reach Paseo.
