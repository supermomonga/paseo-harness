---
number: 16
title: Map Paseo modes to dsh permission presets and offer Auto review
status: accepted
date: 2026-11-29
links:
- target: 13
  kind: amends
- target: 22
  kind: amendedby
---

# Map Paseo modes to dsh permission presets and offer Auto review

## Context and Problem Statement

ADR 13 left three Paseo modes (Ask, Auto, Full access) that set dsh's sandbox mode and approval policy directly. dsh 0.2.2-rc.5 groups these settings into permission presets (`ctx.permissionPresets`: `workspace-write`, `danger-full-access`, `read-only`) and reserves a fourth, `auto`, for `@deepseek-ai/dsh-experimental-auto-review`. Auto review uses Full access's sandbox with the `ask` approval policy, and before each tool call asks the agent's current model to review it; a rejected call goes to the user's approval instead of running. dsh ships it switched off and marks it experimental.

Should paseo-harness offer Auto review, and how should modes reach dsh?

## Decision Drivers

* Offer dsh's own Auto review instead of a paseo-harness imitation.
* A mode must be one dsh setting, restored the way dsh restores it.
* Users must be able to see that Auto review is not a sandbox.

## Considered Options

* Select dsh permission presets, and add an "Auto review" mode on the `auto` preset
* Keep setting the sandbox and approval policy, and leave Auto review out

## Decision Outcome

Chosen option: "Select dsh permission presets, and add an 'Auto review' mode on the `auto` preset", because the preset is the unit dsh uses for the same choice, and it is the only supported way to select Auto review.

* The Bundle's patch inserts `@deepseek-ai/dsh-experimental-auto-review` into the profile.
* Modes: Ask (`workspace-write`, and the Bundle confirms tools that are not read-only), Auto (`workspace-write`), Auto review (`auto`), and Full access (`danger-full-access`, unattended).
* Opening a session applies the mode's preset when the session is new or when dsh's restored preset differs from the mode Paseo saved.
* When Auto review rejects a call, Paseo's approval shows dsh's reason first, followed by the model's description of the call.

### Consequences

* Good, because Auto review behaves exactly as in dsh, including its review policy.
* Good, because modes follow dsh's own preset semantics.
* Bad, because Auto review is experimental: it runs without a sandbox, can allow unsafe calls or block useful ones, and spends tokens on each review.
* Bad, because a session that used Auto review can be restored only by a profile that still loads the Auto review plugin.

### Confirmation

An end-to-end test switches a session to Auto review. In a real session with Auto review, an ordinary command ran without asking, and a deletion authorized only by a file and a tool answer reached Paseo as an approval request.

## Pros and Cons of the Options

### Select dsh permission presets, and add Auto review

* Good, because it reuses dsh's presets and review.
* Bad, because it depends on an experimental dsh plugin.

### Keep setting the sandbox and approval policy, and leave Auto review out

* Good, because it avoids experimental code.
* Bad, because users lose dsh's Auto review, and two settings can drift apart.

## More Information

This amends ADR 13, which describes the modes as setting the sandbox and approval policy directly.
