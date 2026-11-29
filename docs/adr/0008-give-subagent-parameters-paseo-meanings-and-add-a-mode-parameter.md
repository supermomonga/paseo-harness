---
number: 8
title: Give subagent parameters Paseo meanings and add a mode parameter
status: superseded
date: 2026-11-29
links:
- target: 4
  kind: amends
- target: 9
  kind: supersededby
---

# Give subagent parameters Paseo meanings and add a mode parameter

## Context and Problem Statement

ADR 6 lets a child agent run on any Paseo Provider and left open how the `subagent` tool expresses that. In dsh 0.2.2-rc.1, `subagent` takes `{cwd?, description, prompt, agent_preset?, provider?, model?, reasoning_effort?}`. There, `provider` and `model` select a dsh Route. Paseo selects a child's Provider and model as `"provider/model"`, with a separate mode and thinking option. ADR 4 keeps the built-in tool parameters.

How should `subagent` let the model choose a child's Provider, model, and mode?

## Decision Drivers

* Stay as close to dsh's parameter shape as possible (ADR 4).
* Let the model choose any Paseo Provider and its models.
* Let the model choose how much autonomy a child gets.

## Considered Options

* Keep the dsh parameter names with Paseo meanings, and add `mode`
* Put `"provider/model"` into `model`, and drop `provider`
* Keep the dsh meanings, and add separate Paseo parameters

## Decision Outcome

Chosen option: "Keep the dsh parameter names with Paseo meanings, and add `mode`", because it keeps the parameter names dsh's model already sees and adds only what Paseo needs.

* `provider` names a Paseo Provider (for example, `claude`, `codex`, or `paseo-harness`).
* `model` names a model of that Provider. For `paseo-harness`, it names a Route.
* `reasoning_effort` selects the Provider's thinking option.
* `mode` is a new parameter that selects the child's mode.
* When `provider` and `model` are omitted, the child uses the parent's.
* When `mode` is omitted, a `paseo-harness` child uses the parent's mode, and a child on another Provider uses that Provider's default mode.
* The tool description lists the Providers, models, and modes that Paseo reports, so the model can choose among them.

### Consequences

* Good, because existing parameter names remain, and Paseo's Providers become available to the model.
* Bad, because `provider` and `model` no longer mean what they mean in dsh, which can surprise anyone who knows dsh.
* Bad, because `mode` is a parameter that dsh's `subagent` does not have.
* Bad, because the tool description depends on Paseo's catalog and must be refreshed when it changes.

### Confirmation

During implementation, verify that `subagent` creates children on `paseo-harness` and on another Provider with the requested model and mode, and that omitted values fall back as described.

## Pros and Cons of the Options

### Keep the dsh parameter names with Paseo meanings, and add `mode`

* Good, because the model sees familiar parameter names.
* Bad, because two parameters change meaning, and one is new.

### Put `"provider/model"` into `model`, and drop `provider`

* Good, because it matches Paseo's own format.
* Bad, because it removes a dsh parameter and changes the format of another.

### Keep the dsh meanings, and add separate Paseo parameters

* Good, because the dsh meanings stay intact.
* Bad, because two parameters would select a Provider, and the model could set them inconsistently.

## More Information

Amends ADR 4: `subagent` keeps the built-in parameter names, but `provider` and `model` take Paseo meanings, and `mode` is added. Related: ADR 6 lets children run on any Paseo Provider.
