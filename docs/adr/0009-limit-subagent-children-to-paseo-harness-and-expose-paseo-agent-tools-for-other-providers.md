---
number: 9
title: Limit subagent children to paseo-harness and expose Paseo agent tools for other Providers
status: accepted
date: 2026-11-29
links:
- target: 8
  kind: supersedes
- target: 4
  kind: amends
- target: 6
  kind: amends
- target: 65
  kind: amendedby
---

# Limit subagent children to paseo-harness and expose Paseo agent tools for other Providers

## Context and Problem Statement

ADR 6 let a `subagent` child run on any Paseo Provider. ADR 8 then reinterpreted `subagent`'s `provider` and `model` parameters as a Paseo Provider and its model, and added a `mode` parameter. ADR 4 hid Paseo MCP tools that duplicate a replacement tool, including Paseo's agent tools (`create_agent`, `send_agent_prompt`, `cancel_agent`, `list_agents`, and others).

Changing the meaning of dsh's parameters works against the reason for keeping dsh's tool shape in the first place. Paseo's agent tools already create children on any Provider. Should `subagent` stay a dsh-shaped tool for dsh children, and leave other Providers to Paseo's own tools?

## Decision Drivers

* Keep `subagent` as close to dsh's built-in tool as possible (ADR 4).
* Still let the model create children on other Paseo Providers.
* Make the split between the two sets of tools obvious to the model.

## Considered Options

* `subagent` creates only `paseo-harness` children; Paseo's agent tools stay visible for other Providers
* `subagent` creates children on any Provider (ADR 8)
* `subagent` creates only `paseo-harness` children; Paseo's agent tools stay hidden

## Decision Outcome

Chosen option: "`subagent` creates only `paseo-harness` children; Paseo's agent tools stay visible for other Providers", because it keeps dsh's parameter meanings and still gives the model every Provider through Paseo's own tools.

* `subagent` always creates a child on the `paseo-harness` Provider.
* `provider`, `model`, and `reasoning_effort` keep their dsh meanings: `provider` and `model` select a Route, and `reasoning_effort` is dsh's reasoning effort. When they are omitted, the child uses the parent's Route and reasoning effort.
* `mode` remains as the only parameter that dsh's `subagent` lacks. It selects one of the `paseo-harness` modes, and it defaults to the parent's mode.
* Paseo's agent MCP tools stay visible to the model for children on other Providers. The tool descriptions and the system prompt state the split: `subagent` for `paseo-harness` children, and Paseo's agent tools for children on other Providers.

### Consequences

* Good, because `subagent`'s parameters mean what they mean in dsh, apart from the added `mode`.
* Good, because the model can still create children on any Provider.
* Good, because `subagent`'s description no longer depends on Paseo's Provider catalog.
* Bad, because two sets of agent tools are visible, and the model must pick by Provider.
* Bad, because the completion of a child created through Paseo's agent tools arrives as Paseo's notification prompt, not as the Bundle's completion notice.

### Confirmation

During implementation, verify that `subagent` creates only `paseo-harness` children with the selected Route and mode, and that the model can create a child on another Provider through Paseo's `create_agent`.

## Pros and Cons of the Options

### `subagent` creates only `paseo-harness` children; Paseo's agent tools stay visible for other Providers

* Good, because each tool keeps its own meaning.
* Bad, because the model sees two ways to create a child.

### `subagent` creates children on any Provider (ADR 8)

* Good, because one tool creates every child.
* Bad, because `provider` and `model` stop meaning what they mean in dsh.

### `subagent` creates only `paseo-harness` children; Paseo's agent tools stay hidden

* Good, because the model sees only one way to create a child.
* Bad, because the model cannot create children on other Providers.

## More Information

Supersedes ADR 8. Amends ADR 4 (Paseo's agent tools are no longer hidden) and ADR 6 (`subagent` children run only on `paseo-harness`).
