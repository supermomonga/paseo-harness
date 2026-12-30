---
number: 15
title: Serve the plugin's goal, jobs, and trajectory views from the Bundle over the harness channel
status: accepted
date: 2026-11-29
links:
- target: 64
  kind: amendedby
---

# Serve the plugin's goal, jobs, and trajectory views from the Bundle over the harness channel

## Context and Problem Statement

dsh's Web app shows a session's goal with its controls, its background jobs with their output, and a trajectory of every prompt, model request, and tool call with timings and tokens. paseo-harness brings these to Paseo. Paseo 0.18.1's provider protocol has no place for goals, background jobs, or per-request trajectories, so they need the Provider Plugin's own UI: composer pills, agent panels, plugin RPCs, and plugin subscriptions.

The data lives in the dsh process of each session (`ctx.goals`, `ctx.jobs`, and the session's event log). Plugin RPC and subscription handlers run in the plugin server process and receive only their input, not the calling agent.

How should the plugin's UI read and change this state?

## Decision Drivers

* The dsh process owns the state; the plugin must not read dsh's storage directly while a session runs.
* Pills must appear and change without polling every agent.
* The UI must keep working after a reconnect or plugin reload.

## Considered Options

* Push state and answer queries over the existing stdio channel between the Bundle and the Provider Plugin
* Emit plugin timeline items from the Provider and render them
* Read dsh's session files from the plugin server

## Decision Outcome

Chosen option: "Push state and answer queries over the existing stdio channel between the Bundle and the Provider Plugin", because it keeps dsh the only owner of its state and reuses the channel that already carries every session.

* The Bundle sends a `state` message with the goal and the jobs when the goal, its activation, or a job's state changes (coalesced, without output chunks) and once when the session is ready.
* The Provider Plugin keeps the latest state per Paseo agent in memory and serves the subscription `agents.state`, which pushes the state of every paseo-harness agent with a goal or jobs on each change. The client follows paseo-harness agents with Paseo's agent list and shows a Goal pill and, while jobs run, a jobs pill.
* RPCs `goal.action`, `jobs.output`, `jobs.kill`, `trajectory.list`, and `trajectory.detail` take an `agentId`; the Provider Plugin forwards them as `query` messages to the agent's running session and returns its `query.result`. They fail with `SESSION_NOT_RUNNING` when the agent has no running session.
* Job output is read with dsh's non-consuming `readAt`, so the model's own output cursor never moves. The trajectory is built from the session's events on each request.
* dsh's task list stays in Paseo's built-in Tasks pill, sent as Paseo task timeline items with each task's text as its stable id, and as an empty list when the next turn starts, since dsh clears the list then.

### Consequences

* Good, because Paseo shows dsh's goal, jobs, and trajectory without changes to Paseo.
* Good, because the plugin's state is only a cache; reloading the plugin loses nothing durable.
* Bad, because goal actions, job output, and the trajectory are unavailable while an agent has no running session; the last goal stays visible.
* Bad, because the trajectory is rebuilt from all events on each request, which costs more on long sessions.

### Confirmation

End-to-end tests query the trajectory list and details, create, pause, and clear a goal, and check the reported state. In Paseo's web app, a background job shows the jobs pill and its output in the jobs panel, `/goal` shows the Goal pill and its popover, and `/trajectory` opens the trajectory panel.

## Pros and Cons of the Options

### Push state and answer queries over the existing stdio channel

* Good, because dsh stays the owner of the state, and the channel already exists.
* Bad, because it needs a running session.

### Emit plugin timeline items from the Provider and render them

* Good, because the items persist in Paseo's timeline.
* Bad, because goals and jobs are state, not events; timeline items would multiply on every change and could not act on dsh.

### Read dsh's session files from the plugin server

* Good, because it works without a running session.
* Bad, because it duplicates dsh's projections, races the live writer, and cannot change the goal or stop a job.

## More Information

The protocol types are `HarnessState`, `HarnessQueries`, and the `state`, `query`, and `query.result` messages in `@supermomonga/paseo-harness-protocol`.
