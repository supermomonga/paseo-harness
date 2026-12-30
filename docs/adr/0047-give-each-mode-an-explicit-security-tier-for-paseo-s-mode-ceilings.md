---
number: 47
title: Give each mode an explicit security tier for Paseo's mode ceilings
status: accepted
date: 2026-12-19
links:
- target: 22
  kind: amends
- target: 66
  kind: amendedby
---

# Give each mode an explicit security tier for Paseo's mode ceilings

## Context and Problem Statement

ADR 22 gives the paseo-harness modes the display icons and color tiers of Paseo's own providers. Paseo 0.20.0 also has each provider mode declare `permissionTier`, a closed security tier (`planning`, `safe`, `moderate`, `dangerous`) separate from the display `colorTier`, which Paseo uses for MCP mode-ceiling checks and for cross-provider mode changes. When a mode omits it, Paseo currently falls back to its color tier, but that fallback is temporary, and color no longer states the actual permissions of Auto review.

Which security tier should each paseo-harness mode declare?

## Decision Drivers

* A mode's security tier must match what the mode can do, not how its icon is colored.
* Paseo's mode ceilings must not let an agent switch to a less constrained mode than the ceiling allows.
* The tiers should stay independent of `isUnattended`, which says whether Paseo can run a mode without the user present.

## Considered Options

* Declare each mode's tier from its sandbox and approval policy, treating Auto review as dangerous because it has no sandbox
* Declare tiers from the display color tiers, keeping Auto review moderate
* Leave `permissionTier` unset and rely on Paseo's color-tier fallback

## Decision Outcome

Chosen option: "Declare each mode's tier from its sandbox and approval policy, treating Auto review as dangerous because it has no sandbox", because it keeps Paseo's security checks tied to what a mode actually permits and does not depend on a compatibility fallback.

* Read Only and Ask are `safe`: Read Only has a read-only sandbox, and Ask uses Workspace Write's sandbox and confirms every non-read-only tool.
* Workspace Write is `moderate`: it writes inside the workspace and asks to leave the sandbox.
* Full access and Auto review are `dangerous`: neither has a sandbox. Auto review's model review is an approval shortcut, not a sandbox, so a mode ceiling must treat it like Full access.
* Full access remains the only `isUnattended` mode, because Auto review still asks about calls its review rejects.
* The display color tiers stay as ADR 22 sets them, so the mode menu looks unchanged.

### Consequences

* Good, because Paseo's MCP mode ceilings and agent-initiated mode changes cannot reach Auto review from a lower ceiling.
* Good, because the modes no longer rely on Paseo's temporary color-tier fallback.
* Bad, because Auto review's display color (moderate) differs from its security tier (dangerous), which must be explained in the code.

### Confirmation

A unit test asserts the `permissionTier` of every mode, and Paseo's mode merging preserves each mode's explicit tier.

## Pros and Cons of the Options

### Declare tiers from permissions, with Auto review dangerous

* Good, because the tier matches the absence of a sandbox.
* Good, because it needs no changes to the display colors or `isUnattended`.
* Bad, because the same mode shows a moderate color while carrying the dangerous tier.

### Keep Auto review at moderate to match its display color

* Good, because the visual and security tiers agree.
* Bad, because a mode with no sandbox could be entered from a workspace-write ceiling.

### Leave `permissionTier` unset

* Good, because it needs no code.
* Bad, because Paseo's fallback is marked for removal, and Auto review's color misrepresents its permissions.
