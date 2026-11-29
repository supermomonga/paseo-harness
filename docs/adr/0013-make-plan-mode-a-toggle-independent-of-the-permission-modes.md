---
number: 13
title: Make plan mode a toggle independent of the permission modes
status: accepted
date: 2026-11-29
links:
- target: 16
  kind: amendedby
---

# Make plan mode a toggle independent of the permission modes

## Context and Problem Statement

The first release offered four Paseo modes for the paseo-harness Provider: Plan, Ask, Auto, and Full access. Plan forced dsh's sandbox to `read-only` and turned on dsh's plan mode. Approving the plan switched to the last other mode used in the session, or to Ask when the agent started in Plan.

dsh itself treats plan mode differently (`@deepseek-ai/dsh-plan-mode` in 0.2.2-rc.5):

* Plan mode is per-agent collaboration state. While it is on, dsh adds a guidance section to each request, and `exit_plan_mode` presents the plan for review.
* "Sandbox mode and approval policy enforce restrictions independently and do not read or write plan state." Approving a plan only removes the guidance section, so work continues with the same sandbox and approval policy as during planning.

The four-mode design therefore could not combine planning with Auto or Full access, changed the permissions on approval, and did not match what dsh users expect. paseo-plugin-zcode-provider already shows Plan as an independent composer toggle.

How should paseo-harness expose plan mode?

## Decision Drivers

* Behave like dsh, so dsh's own prompts and expectations about plan mode hold.
* Make it obvious to users what approving a plan changes.
* Allow planning under any permission mode.

## Considered Options

* A composer toggle backed by a provider option, independent of three permission modes
* Plan as one of four modes (the first release)

## Decision Outcome

Chosen option: "A composer toggle backed by a provider option, independent of three permission modes", because it matches dsh's semantics and makes approving a plan change nothing but the plan state.

* The Paseo modes are Ask, Auto, and Full access. They set only dsh's sandbox and approval policy, and whether the Bundle confirms tools.
* The provider option `plan_mode` (a boolean) holds dsh's plan mode and appears as the **Plan** toggle in the composer. Changing it turns dsh's plan mode on or off without touching the mode.
* When dsh changes plan mode itself (an approved plan, `/plan`, or `/plan off`), the Bundle publishes the new `plan_mode` value, so Paseo stores what runs.
* An agent saved with the former `plan` mode opens in Ask with plan mode on.

### Consequences

* Good, because approving a plan keeps the permission mode, as in dsh.
* Good, because planning works under Auto and Full access too.
* Bad, because the sandbox no longer enforces read-only planning; as in dsh, only the guidance keeps the model from editing while it plans.
* Bad, because Ask mode asks for every command while planning, including read-only ones such as `ls`, since the toggle does not change approvals.

### Confirmation

The end-to-end tests check that `plan_mode` turns plan mode on and off without changing the mode, that `/plan` publishes `plan_mode: true`, and that an agent saved with the former `plan` mode opens in Ask with plan mode on.

## Pros and Cons of the Options

### A composer toggle backed by a provider option, independent of three permission modes

* Good, because it follows dsh.
* Bad, because planning is not sandboxed read-only.

### Plan as one of four modes (the first release)

* Good, because the read-only sandbox enforces planning.
* Bad, because approving a plan changes the permissions, and planning cannot combine with Auto or Full access.

## More Information

The four modes were chosen in the initial design interview and were not recorded in an ADR; this record replaces that choice.
