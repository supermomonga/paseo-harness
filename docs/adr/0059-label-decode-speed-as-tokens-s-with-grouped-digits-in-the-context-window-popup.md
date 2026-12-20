---
number: 59
title: Label decode speed as Tokens/s with grouped digits in the context-window popup
status: accepted
date: 2026-12-20
links:
- target: 58
  kind: amends
---

# Label decode speed as Tokens/s with grouped digits in the context-window popup

## Context and Problem Statement

ADR 58 added a decode-speed row to the context-window popup labelled `tok/s`. Users asked for a
clearer English label and for large values to be grouped with commas, as in `1,585` rather than
`1585`. The Trajectory panel shows the same reading in its summary line, so both surfaces should
use the same wording and number format.

## Decision Drivers

* Label the row in natural English, keeping the unit recognizable as tokens per second.
* Make four-digit and larger speeds easy to read at a glance.
* Keep ADR 58's decode measurement and dsh Web's precision rule (whole numbers at 10 or above,
  one decimal below).
* Show the same label and number format in the context-window popup and the Trajectory summary.

## Considered Options

* Label `Tokens/s` with comma-grouped digits
* Label `Token/s` with comma-grouped digits
* Keep `tok/s` and group digits only
* Abbreviate large speeds as `1.6K` instead of grouping digits

## Decision Outcome

Chosen option: "Label `Tokens/s` with comma-grouped digits", because English rate units use the
plural noun (`tokens/s`), so `Tokens/s` reads more naturally than `Token/s`, and commas preserve
the exact speed that dsh reports without switching units.

### Consequences

* Good, because `Tokens/s` states the unit in plain English and `1,585` is easier to read than
  `1585`.
* Good, because one shared formatter in `packages/provider/shared/format.ts` keeps the Bundle's
  `session.metrics` row and the Provider Plugin's Trajectory summary consistent.
* Good, because ADR 58's decode formula and scope are unchanged; only the label and digit grouping
  change.
* Bad, because the display now differs from dsh Web's ungrouped tok/s formatting.
* Bad, because the row label takes more horizontal space in the popup's two-column metrics list.

### Confirmation

Unit tests cover `formatTokensPerSecond`, including `1585` to `1,585`, `1000` to `1,000`, and the
existing precision cases. The real-dsh end-to-end suite checks that `session.metrics` carries a
positive `Tokens/s` row with an optionally grouped value.

## Pros and Cons of the Options

### Label `Tokens/s` with comma-grouped digits

* Good, because the plural unit matches how English names a rate.
* Good, because the full number stays visible and unambiguous.
* Bad, because it is wider than `tok/s` and differs from dsh Web.

### Label `Token/s` with comma-grouped digits

* Good, because it is shorter than `Tokens/s`.
* Bad, because singular `Token/s` is less natural English for a rate.

### Keep `tok/s` and group digits only

* Good, because it stays compact and consistent with dsh Web.
* Bad, because users asked for a clearer label than `tok/s`.

### Abbreviate large speeds as `1.6K`

* Good, because it stays short for very large speeds.
* Bad, because it hides the exact reading that the popup's other metrics show in full.

## More Information

This amends ADR 58's label and formatting decision. The decode-speed definition, baselining, and
placement after the Cache row remain as ADR 58 records them.
