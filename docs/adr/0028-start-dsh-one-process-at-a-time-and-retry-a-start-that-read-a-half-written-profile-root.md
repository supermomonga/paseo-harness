---
number: 28
title: Start dsh one process at a time, and retry a start that read a half-written profile root
status: accepted
date: 2026-12-03
links:
- target: 2
  kind: amends
---

# Start dsh one process at a time, and retry a start that read a half-written profile root

## Context and Problem Statement

Paseo reported the provider unavailable: "dsh exited with code 1: … ConfigFileError: failed to validate config file …/profiles/paseo-harness/cordis.yml … TypeError: config file must be a top-level array". The Harness Home's logs held the same failure every few minutes.

dsh rewrites the profile's root `cordis.yml` at every start (`prepareProfile` and `composeProfile` in `profile-boot.ts`) with `writeFileSync`, which truncates the file before writing it. A second dsh process of the same profile that reads the file in that moment sees it empty and stops. The plugin starts many short-lived dsh processes for one profile, often together: the usage poller reads each provider in its own admin process (ADR 18), and catalog, admin, and session processes start whenever Paseo asks. A failed catalog request leaves Paseo showing the provider unavailable until it asks again.

How should the plugin avoid it?

## Decision Drivers

* dsh's own startup is not ours to change.
* A start must not fail because another one ran at the same moment.
* Waiting should be short, and nothing should wait forever.

## Considered Options

* Take turns: start one dsh process at a time, and retry a start that lost this race
* Only retry a start that lost the race
* Read every provider's usage in one admin process

## Decision Outcome

Chosen option: "Take turns: start one dsh process at a time, and retry a start that lost this race", because the turn removes the race among the plugin's own processes, and the retry covers any dsh started elsewhere.

* `HarnessProcess.spawn` returns at once but starts dsh only when the plugin's earlier starts are done: each start holds the turn until its process reports ready or exits, or for at most 20 seconds. Messages sent before the process exists are kept for it, and closing it before then cancels the start.
* A process that exits before it is ready with dsh's "config file must be a top-level array" is started again, up to twice, after a short pause. Nothing has been exchanged with it yet, so the caller sees only the started process.
* The profile check during setup (`--dump-config`) takes the same turn and retries the same way.

### Consequences

* Good, because concurrent requests no longer fail, and Paseo no longer shows the provider unavailable for this reason.
* Bad, because starts that used to overlap now follow each other, about a second apart; ten at once took ten seconds.
* Bad, because a dsh process started outside the plugin can still race; the retry then covers it.

### Confirmation

Unit tests run a stand-in dsh that fails as dsh does: one lost race is started again and becomes ready, repeated ones give up with the error, and a start waits for the one before it. In the user's Harness Home, ten admin processes started at once (three usage readings per provider three times, and a Models snapshot) all succeeded with no new failure in the logs, and Paseo showed the provider available again.

## Pros and Cons of the Options

### Take turns, and retry

* Good, because the race cannot occur among the plugin's processes.
* Bad, because starts are serialized.

### Only retry

* Good, because starts stay concurrent.
* Bad, because every concurrent start still risks a failed first attempt, and repeated races can exhaust the retries.

### One admin process for all usage readings

* Good, because the poller starts fewer processes.
* Bad, because catalog, session, and admin starts still overlap.
