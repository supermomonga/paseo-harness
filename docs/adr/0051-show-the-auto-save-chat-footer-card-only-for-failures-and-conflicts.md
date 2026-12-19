---
number: 51
title: Show the auto-save chat footer card only for failures and conflicts
status: accepted
date: 2026-12-19
links:
- target: 48
  kind: amends
---

# Show the auto-save chat footer card only for failures and conflicts

## Context and Problem Statement

ADR 48 added a chat footer card that renders while auto-save memory extraction is running and
when the latest extraction failed or was skipped by a conflict. ADR 42 made background extraction
on by default, so every eligible completed turn runs an extraction request. A short turn's
extraction can finish in about a second, which makes the running card appear and disappear before
the user can read what it is. The transient card is easy to mistake for an error or a notification
and shifts the chat layout for a moment.

## Decision Drivers

* Surface only auto-save states the user needs to act on: failures and conflicts with another
  writer.
* Keep normal background extraction out of the chat so it neither flashes nor shifts the layout.
* Keep the failure card's **Open Memory** button and the existing extraction state reported to
  Paseo.
* Avoid timers, minimum display durations, and new UI surfaces whose behavior is hard to predict.

## Considered Options

* Show the chat footer card only for failed or conflicted extractions.
* Delay the running card until extraction has lasted some seconds, then show it.
* Keep the running card and show a completion result for a short while.
* Move the running state to a composer pill and keep the card for failures and conflicts.

## Decision Outcome

Chosen option: "Show the chat footer card only for failed or conflicted extractions", because it
removes the flash without adding timers or another surface, and matches ADR 48's goal of surfacing
only actionable auto-save states.

* `autoMemoryFooterCard()` returns `undefined` for running extractions, normal saves, and quiet
  skips. It renders a warning or error card only when extraction is not running and the latest
  outcome failed or was skipped because memory changed during the run.
* While an extraction is running, the footer item also hides a card left by a previous failure;
  the new result shows after the run only if it failed or conflicted.
* The Bundle and Provider Plugin keep reporting `memory.extraction` with `running`, `last`, and
  `error`; the chat footer card is the only consumer that stops rendering the running state.
* The card keeps the **Open Memory** button and opens the Memory agent panel. The README and
  OVERVIEW pages describe the card as showing failures and conflicts only.

### Consequences

* Good, because quick normal extractions no longer flash a large card or shift the chat layout.
* Good, because failures and conflicts stay persistently visible with a path to the Memory panel.
* Bad, because the chat no longer shows that background extraction is currently running, so a long
  extraction has no chat feedback until it finishes.
* Bad, because a failure from the previous turn disappears from the footer while a new extraction
  runs and reappears only if the new extraction also fails.

### Confirmation

Client unit tests check that the footer card is hidden while extraction is running (including when
the previous outcome was an error), hidden for saved and quiet-skip outcomes, and shown for failed
and conflicted outcomes. The README and the provider README, OVERVIEW, and Chinese OVERVIEW
describe the card as showing failures and conflicts only. The session state tests and end-to-end
memory tests still cover the reported `running` state.

## Pros and Cons of the Options

### Show the chat footer card only for failed or conflicted extractions

* Good, because no transient UI appears for normal background work.
* Good, because errors and conflicts keep their actionable card.
* Bad, because running extraction has no chat indicator.

### Delay the running card until extraction has lasted some seconds, then show it

* Good, because most quick extractions would never show a card.
* Bad, because a slow extraction that finishes just after the delay still flashes, unless a
  minimum display duration or result transition is added too.

### Keep the running card and show a completion result for a short while

* Good, because a card that appeared can be read with its outcome.
* Bad, because every eligible turn still adds a temporary card to the chat and needs timer state.

### Move the running state to a composer pill and keep the card for failures and conflicts

* Good, because running activity becomes a small status indicator instead of a footer card.
* Bad, because the pill still appears and disappears quickly, adding another transient surface.

## More Information

This amends ADR 48's rule that the chat footer item renders while extraction is running. The
reported extraction state, the failure and conflict card, and the **Open Memory** action stay as
decided there.
