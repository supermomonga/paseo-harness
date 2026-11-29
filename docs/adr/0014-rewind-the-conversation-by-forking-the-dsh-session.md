---
number: 14
title: Rewind the conversation by forking the dsh session
status: accepted
date: 2026-11-29
---

# Rewind the conversation by forking the dsh session

## Context and Problem Statement

Paseo 0.18.1 offers "Rewind to this message" on user messages. For a plugin Provider, the daemon sends `session.revert` with the `revertToken` the Provider attached to that user message. For `conversation` rewinds, the daemon then closes the session and reopens it from the latest `session.persistence` with `history: "replay"`, replaces the timeline with the replay, and puts the message text back in the composer. The Provider must declare `session.revert.conversation` and support persistence and history replay.

dsh 0.2.2-rc.5 keeps each session as an append-only event log; events are never rewritten or truncated. dsh's own Web fork (`dsh-api-session-controller`) creates a new session from an exact event prefix with `buildForkSeed` and `ctx.agents.create({ seed, inheritedEventCount, meta: { isSeeded: true } })`. `ctx.sessions.fork` builds the same live session, but nothing persists it: persistence is attached when an agent is created on the session, so another process cannot open a session made only with `ctx.sessions.fork`.

How should paseo-harness rewind a conversation?

## Decision Drivers

* dsh's session log is append-only; the Bundle must not edit dsh's storage.
* Paseo reopens the agent from the persistence the Provider reports, possibly in a new harness process.
* The rewound conversation must keep everything before the message, including the session's model, goal, and plan state recorded in the log.

## Considered Options

* Fork into a new dsh agent session from the event prefix before the message
* `ctx.sessions.fork` alone
* Truncate or rewrite the session log

## Decision Outcome

Chosen option: "Fork into a new dsh agent session from the event prefix before the message", because it is how dsh itself forks, it leaves the original session intact, and the new session is persisted and can be opened by any process.

* Every user message, live and replayed, carries `messageId` (dsh's message id) and a `revertToken` that holds the same id.
* `session.revert` with scope `conversation` cancels a running turn, flushes the session, and finds the boundary: for a message that started its turn, the event before that `turn/start`; for a message steered into a running turn or queued behind another user message, the event before the message.
* The Bundle creates a dsh agent on a new session id from `buildForkSeed(events, boundary)` with `inheritedEventCount = boundary + 1`, flushes it, disposes it, and reports the new `dshSessionId` in `session.persistence` before `request.completed`.
* `files` and `both` scopes are refused: dsh has no file checkpoints for paseo-harness to restore.

### Consequences

* Good, because the original dsh session is never changed, and earlier states stay available in the Harness Home.
* Good, because the fork closes an open turn with dsh's own synthetic closers.
* Bad, because every rewind leaves the previous session behind in the Harness Home.
* Bad, because a message sent as a dsh command (for example `/goal`) has no user message in dsh's log, so it carries no revert token and cannot be rewound, and it is missing from the replayed timeline.
* Bad, because files the agent changed are not restored.

### Confirmation

An end-to-end test sends two prompts, rewinds to the second, and reopens the reported persistence with history replay; only the first prompt is replayed, and it carries a revert token. Unit tests cover the boundary rules. Rewinding a message in Paseo's web app restores its text to the composer and removes it and its reply.

## Pros and Cons of the Options

### Fork into a new dsh agent session from the event prefix before the message

* Good, because it matches dsh's Web fork and keeps storage append-only.
* Bad, because rewinds accumulate sessions.

### `ctx.sessions.fork` alone

* Good, because it is one call.
* Bad, because the forked session is never written to storage, so the reopened agent cannot find it.

### Truncate or rewrite the session log

* Good, because no extra sessions accumulate.
* Bad, because it breaks dsh's append-only storage contract and could corrupt sessions dsh still caches.

## More Information

Paseo's rewind flow is in `@getpaseo/server` 0.18.1 (`PluginAgentSession.revert`, `agent-manager.rewind`). dsh's fork is `SessionCommands.fork` in `@deepseek-ai/dsh-api-session-controller`.
