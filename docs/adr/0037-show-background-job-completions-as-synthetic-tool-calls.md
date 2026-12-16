---
number: 37
title: Show background job completions as synthetic tool calls
status: accepted
date: 2026-12-16
---

# Show background job completions as synthetic tool calls

## Context and Problem Statement

dsh starts a background bash command with `run_in_background` and later injects a `user/message` into the session when the job settles. Its `source` is `{ kind: "tool-jobs", form: "notice", summary }`, where `summary` is a bounded one-line account such as `bash sleep 60; tail log [status: completed, exit code: 0]`. The notice can wake an idle agent into a new turn, or be injected into a busy turn's next step. The Bundle currently turns that message into a Paseo `notification` item at `level: "info"`.

Paseo renders every info notification as a blue alert card with an info icon outside the collapsed tool-call groups (it groups only consecutive `tool_call` and `thought` items). That made the dsh background command completion look like a system alert, repeat the raw command in the timeline, and split the surrounding tool groups. Built-in Claude maps its `task_notification` system records into a synthetic `tool_call` with a `plain_text` detail and a wrench icon; Claude and Codex also keep the live inventory in Paseo's Background work pill. The plugin provider protocol has no `background_work` event, so the Provider Plugin keeps its own jobs pill and panel (ADR 15).

How should the Bundle present a dsh background job completion in Paseo's timeline?

## Decision Drivers

* A completion must not look like a system-level alert or break tool groups.
* A completion that wakes an agent into a new turn must leave a visible cause in the timeline, including history replay.
* A completion must stay visible when the jobs pill has already disappeared.
* The Plugin Provider protocol should not need a change for a normal background job completion.
* The existing jobs pill and jobs panel stay the place to follow output and stop running jobs (ADR 15).

## Considered Options

* Keep the info `notification` card
* Convert the notice into a synthetic `tool_call` with a `plain_text` detail
* Drop the notice from the timeline and leave completions to the jobs pill and panel

## Decision Outcome

Chosen option: "Convert the notice into a synthetic `tool_call` with a `plain_text` detail", because it matches Claude's timeline treatment, keeps the cause of an autonomous turn visible, and is supported by Paseo's provider protocol without making job completion a system alert.

* The Bundle maps each dsh `user/message` whose `source.kind` is `tool-jobs` to a synthetic `tool_call` instead of a `notification`.
* The call has `name: "background_job"`, a `plain_text` detail with label `Completed`, `Failed`, or `Stopped` (for `killed`), icon `square_terminal`, and the complete dsh notice text. The expanded row keeps the job id, command, status line, exit code, and any inline output.
* Status follows dsh's own vocabulary: `completed` (including a nonzero exit code, which is shown in the text) becomes `completed`; `killed` becomes `canceled`; `failed` becomes `failed` with the status detail as the error. The metadata records `synthetic: true`, `source: "dsh_tool_jobs"`, the dsh status, and whichever of `jobId`, `kind`, and `exitCode` the notice exposes.
* The item id and call id derive from the dsh event sequence and message id, so live and replayed timelines produce the same item. A notice dsh does not inject (for example a completion already collected with `job_output`, or a job the model itself killed) produces no row.
* When a notice wakes an idle agent, dsh logs the `user/message` before the new turn starts. The Bundle buffers that completion until the `turn/start` handler has emitted `session.turn` `started`, so the Plugin Provider attaches it to the turn the completion caused. A notice injected during an active turn is emitted at once into that turn.
* Other notices stay unchanged: router switches and waits, goal round starts, and child-agent completions that have no other timeline row remain `notification` items. Only `tool-jobs` leaves `noticeText`.
* The jobs pill, jobs panel, `/jobs`, and their state over the harness channel stay as ADR 15 defines them. The timeline row is the durable record of the completion; the pill and panel remain the live controls.

### Consequences

* Good, because a background job completion joins the surrounding tool group in Overview mode and reads as one more tool row when expanded.
* Good, because a woken turn has a visible, replayed cause in the timeline after the jobs pill disappears.
* Good, because no info notification noise or raw command alert is added for routine job completion.
* Bad, because the synthetic call is counted as an "other tool" in Paseo's Overview summary, as Claude's `task_notification` is.
* Bad, because the Bundle parses dsh's bounded status line to recover `status`, `exitCode`, and failure detail; the full notice text remains the fallback when a summary is truncated.

### Confirmation

Unit tests cover completed, nonzero-exit, killed, failed, truncated-summary, compact, and replay-stable mappings. An end-to-end test runs a background bash command, lets its turn end, waits for the notice to wake a new turn, and checks that the first event after the wake is a synthetic `background_job` tool call, that no `tool-jobs` notification item is emitted, and that the row carries the command, status, and metadata.

## Pros and Cons of the Options

### Keep the info `notification` card

* Good, because the Bundle does not invent a tool call.
* Bad, because Paseo draws a routine completion as an alert card outside tool groups.
* Bad, because the raw `bash ... [status: ...]` summary reads like a system notice rather than agent activity.

### Convert the notice into a synthetic `tool_call` with a `plain_text` detail

* Good, because it matches Paseo's built-in Claude treatment and stays inside Paseo's normal tool UI.
* Good, because it preserves a visible cause for a woken turn and for replay.
* Bad, because the timeline row is synthetic and counts as another tool call in Overview summaries.

### Drop the notice from the timeline and leave completions to the jobs pill and panel

* Good, because the timeline has no synthetic tool call at all.
* Bad, because a completion that wakes the agent into a new turn has no visible cause in the timeline or its replay once the jobs pill disappears.
* Bad, because a user reading an old session cannot tell which background job triggered a turn.
