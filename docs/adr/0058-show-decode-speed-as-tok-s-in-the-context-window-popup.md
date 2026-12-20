---
number: 58
title: Show decode speed as tok/s in the context-window popup
status: accepted
date: 2026-12-20
links:
- target: 59
  kind: amendedby
---

# Show decode speed as tok/s in the context-window popup

## Context and Problem Statement

Paseo's context-window popup already shows the Bundle's session metrics (Turns, Tokens, Cache) and the
current provider's quota (ADR 52). Users asked to see generation speed there too, preferably labelled
`tok/s` rather than `TPS`. dsh has the measurement ingredients in its `sessionStats` projection
(`ttftMs`, `decodeMs`, `decodeTokens`, plus turn/step counts) and its Web UI computes tok/s as
`decodeTokens / (decodeMs / 1000)`. That projection is mounted by `dsh-web-app`, however, while the
paseo-harness profile composes only `dsh-base` and the paseo-harness Bundle, so paseo-harness sessions
do not register it.

## Decision Drivers

* Show generation speed in Paseo's existing context-window popup without a Paseo change.
* Use dsh's own decode timing so paseo-harness and dsh Web report the same kind of figure.
* Keep the figure consistent with the live Turns/Tokens/Cache rows in the same popup.
* Label the row `tok/s` because it reads more clearly than `TPS`.
* Avoid duplicating dsh's stream-timing logic in the Bundle when a dsh unit already provides it.

## Considered Options

* Mount dsh's `session-stats` unit in the Bundle and read its `sessionStats` projection for the popup's tok/s
* Compute decode timing in the Bundle from `assistant/message` stream timestamps and usage, reusing `trajectory.ts`
* Ask Paseo to compute tok/s from its own usage stream events

## Decision Outcome

Chosen option: "Mount dsh's `session-stats` unit in the Bundle and read its `sessionStats` projection
for the popup's tok/s", because it uses dsh's existing, documented decode measurement and matches dsh
Web's definition without adding a second timing implementation.

* The Bundle's `cordis.patch.yml` inserts the `session-stats` row
  (`@deepseek-ai/dsh-session-stats`); `dsh-base` already mounts the `session-projection` registry.
  The package is pinned to the managed dsh version (`0.3.0-rc.4`) and already ships in the managed
  runtime as a dependency of `dsh-web-app`.
* `HarnessSession` reads `ctx.sessionProjections.getProjections(agent.session, ["sessionStats"])`
  and captures the projection's `decodeMs` and `decodeTokens` when the session opens as a baseline.
  At turn end it computes `decodeTokens / (decodeMs / 1000)` over the delta since that baseline, so
  the tok/s covers the same process-local turns as the existing Turns/Tokens/Cache rows, including
  after a resumed session.
* When the delta has positive decode time, `session.metrics` adds `{ label: "tok/s", value }` after
  the Cache row. The value uses dsh Web's formatting: whole numbers at 10 or above, one decimal below.
  The row is omitted when the projection is unavailable or no timed decode exists.
* The figure is decode-only speed: first non-empty delta chunk to `assistant/message` over provider
  output tokens, summed across usage-reporting steps. TTFT and tool time are excluded, and multiple
  steps in a turn are weighted by summed tokens over summed decode time, not averaged.

### Consequences

* Good, because paseo-harness reports the same decode speed definition as dsh Web without a Paseo
  release.
* Good, because the popup gains the reading through the existing provider-owned `session.metrics`
  rows.
* Good, because baselining keeps tok/s scoped to the same turns as the other session metrics on a
  resumed session.
* Bad, because the popup updates tok/s only when a turn completes; streaming updates would need a
  separate `session.metrics` emission path.
* Bad, because the Bundle now relies on dsh's `session-stats` unit being mounted; without it the row
  is silently omitted.
* Bad, because aborted or cancelled steps that assemble no `assistant/message` contribute no decode
  time, matching dsh's `sessionStats` fold.

### Confirmation

Unit tests cover the tok/s formula and dsh Web's number formatting. The real-dsh end-to-end suite runs
a slow streaming mock model and checks that `session.metrics` carries a positive `tok/s` row. The
Repository's `bun run check` builds and embeds the Bundle, typechecks, and runs unit and end-to-end
tests.

## Pros and Cons of the Options

### Mount dsh's session-stats unit and read sessionStats

* Good, because dsh owns the stream-timing fold, including first-token detection and usage guards.
* Good, because the same projection serves dsh Web's stats strip and experimental stats table.
* Good, because the projection folds the durable session log, so paging and compaction do not change
  its totals.
* Bad, because it adds a dsh plugin row and peer dependency to the Bundle.
* Bad, because the Bundle must subtract a session-open baseline to match its live metrics scope.

### Compute decode timing in the Bundle

* Good, because it needs no additional dsh plugin or dependency.
* Good, because `trajectory.ts` already derives first-token time and tok/s from session events.
* Bad, because the Bundle would maintain a second copy of dsh's timing rules and could drift from
  dsh Web.

### Ask Paseo to compute tok/s

* Good, because every provider could share one implementation.
* Bad, because Paseo's usage events carry no decode timing, so this needs a Paseo protocol and UI
  change before paseo-harness can show the reading.

## More Information

dsh's `@deepseek-ai/dsh-session-stats` package documents the `sessionStats` fields and fold rules;
dsh Web computes the same `decodeTokens / (decodeMs / 1000)` value in its stats pills and totals.
This extends the context-window popup work of ADR 52 and sits beside the provider usage readings of
ADR 18.
