---
number: 44
title: Show Command Code's monthly usage from its plan credit allowance
status: accepted
date: 2026-12-19
links:
- target: 19
  kind: amends
---

# Show Command Code's monthly usage from its plan credit allowance

## Context and Problem Statement

Command Code's `/alpha/billing/credits` answer has 5-hour and weekly windows with `used` and `cap`, but no monthly percentage: it gives `credits.monthlyCredits`, `purchasedCredits`, and `freeCredits` in US dollars (ADR 19). paseo-harness therefore showed the summed credits as a dollar balance while OpenCode Go showed its monthly percentage. Command Code's CLI shows a monthly `% used` for the same account by dividing remaining credits by a plan-specific monthly credit allowance that the CLI hardcodes, then starts each month at `subscription.currentPeriodEnd`. The user wants the same monthly usage bar in Paseo's usage display.

## Decision Drivers

* The monthly percentage should match Command Code's CLI, including how extra purchased and free credits count.
* The reading should keep using the provider's own figures with the key stored in dsh.
* Plan allowances come from the CLI rather than the API, so the copied table must be obvious and easy to follow.

## Considered Options

* Compute a monthly window from the CLI's plan credit allowance table
* Keep showing only the dollar balance
* Ask Command Code for a monthly percentage

## Decision Outcome

Chosen option: "Compute a monthly window from the CLI's plan credit allowance table".

* The Bundle holds Command Code's plan-to-monthly-credit table as Command Code's CLI (version 1.100.1) lists it, including `individual-goat` at 70 USD, and matches plan IDs the same way (lowercase, underscores as dashes, longest prefix).
* When the subscription plan is in force and the credits answer has `monthlyCredits`, `commandCodeUsage` adds a `monthly` window with label "Monthly limit" and reset time from the subscription's `currentPeriodEnd`. As the CLI does, `totalPool` is `max(planMonthlyCredits, monthlyCredits) + purchasedCredits + freeCredits`, `totalRemaining` is the sum of the three remaining amounts, and `usedPct` is `(totalPool - totalRemaining) / totalPool * 100`, clamped to 0-100. The window is limited when no credits remain.
* The summed remaining credits stay as the `Credits` balance, so extra purchased or free credits remain visible as dollars.
* A missing plan allowance, an inactive or unknown plan, or a credits answer without `monthlyCredits` leaves the monthly window out.

### Consequences

* Good, because Paseo shows a monthly percentage bar with reset time like Command Code's CLI and OpenCode Go.
* Bad, because the plan allowance table is copied from the CLI and must be updated when Command Code changes its plans or allowances.
* Bad, because the CLI's pool includes purchased and free credits, so the percentage can differ from the share of the plan's monthly credits alone.

### Confirmation

Unit tests cover the plan table and prefix matching, the CLI formula with and without extra credits, the reset time, a remainder above the plan allowance, an exhausted pool, and unknown or inactive plans. The Models tab and Paseo's usage view already render any usage window.

## Pros and Cons of the Options

### Compute a monthly window from the CLI's plan credit allowance table

* Good, because it matches what Command Code's CLI shows without another request.
* Bad, because the table can go stale between CLI releases.

### Keep showing only the dollar balance

* Good, because it needs no copied table and reflects the exact remaining amount.
* Bad, because the monthly allowance cannot be compared by percentage, and it differs from both the CLI and OpenCode Go.

### Ask Command Code for a monthly percentage

* Good, because the provider would own the calculation.
* Bad, because the documented credits and subscription endpoints do not return a monthly percentage.

## More Information

The table and calculation were read from the installed `command-code` 1.100.1 (`dist/cli.mjs`, `projectUsageView` and `getPlanInfo`). Command Code's provider usage endpoints follow ADR 19.
