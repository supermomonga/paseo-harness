---
number: 20
title: List the Command Code models the plan includes, or the ones the user chose
status: accepted
date: 2026-11-30
links:
- target: 19
  kind: amends
---

# List the Command Code models the plan includes, or the ones the user chose

## Context and Problem Statement

ADR 19 lists every visible model of Command Code's catalog, over a hundred, in Paseo's model picker. Most users use a handful, and a plan includes only some of them: Command Code refuses a model the plan does not include. OpenCode Go's route, a `llm-pi-ai` provider, lets the user choose its models on the Models tab; the Command Code route had no such choice.

The catalog gives each model a minimum plan and a category ("premium" or "opensource"). Command Code's CLI decides access from them with a ranked list of plans and the categories each plan includes, and reads the plan from `/alpha/billing/subscriptions` (in force while `active`, `trialing`, or `past_due`). The CLI also lets every model through when the organization has purchased or free credits, which are spent at API prices.

How should the route decide which models Paseo lists?

## Decision Drivers

* The picker should offer only models the user can use, and only the ones the user wants.
* A model left out of the list should not break an agent that already uses it.
* Reading the plan should not slow each short-lived dsh process.
* Paseo's cached model list should follow a changed choice, plan, or catalog.

## Considered Options

* Filter the listing by plan, and narrow it to a chosen list
* Filter the served models themselves
* Keep listing every model, and only let the user choose

## Decision Outcome

Chosen option: "Filter the listing by plan, and narrow it to a chosen list", because the picker then shows only usable, wanted models while every served model still answers a request that names it.

* `llm-commandcode` gains the setting `models`: model IDs in the order Paseo lists them. Empty, the default, lists every model the plan includes.
* Whether a plan includes a model follows Command Code's CLI: by minimum plan when both plans are ranked, else by category; a model whose minimum plan is null is in no plan. No plan in force, an unknown plan, or a model without a known category is not filtered. Credits do not widen the list: the user asked to hide what the plan does not include.
* The route's adapter, a subclass of `PiAiAdapter`, filters `listModels` only. Requests still resolve every visible model (and only ZDR-capable ones with `zdrOnly`, as before), so an agent's earlier choice keeps working and Command Code stays the judge of access.
* The plan is cached in the Harness Home under a hash of the key. A dsh process uses a reading younger than 30 minutes, uses an older one while reading again, and reads it only when it has none for this key. Each usage reading (ADR 18) rewrites it, so the plan rarely goes stale.
* The route registers at once and its listing and resolving wait for the catalog and the plan, and the Bundle reports ready only after dsh's plugin tree settles (within 5 seconds). Before, a route registered after ready could be missing from the first listing.
* The Models tab's Command Code editor shows the plan and how many models it includes, and a model picker offering only those (and only ZDR-capable ones when asked), through the admin action `commandcode.models`. Chosen models can be reordered and removed; one no longer listed says why.
* Paseo rediscovers the model list after the Models tab saves a change, and its catalog revision also covers the cached plan and the catalog's models, so a new plan or catalog takes effect without editing settings.

### Consequences

* Good, because the picker offers only the models the user chose and the plan includes.
* Good, because narrowing the list never breaks a running agent.
* Bad, because the plan table copies Command Code's CLI and must follow its changes; an unknown plan falls back to listing every model.
* Bad, because models outside the plan that credits would pay for are hidden from the picker; only an agent that names one directly can use them.

### Confirmation

Unit tests cover the plan rules against the CLI's table, the subscription states, the chosen list's order, the picker's adoption, and the catalog revision. Against the live service on the GOAT plan with ZDR-only, Paseo listed 63 models (74 included of 105 visible), the picker offered only those, a chosen list of three, then two, showed up in Paseo's model list right after Apply, and both a listed and an unlisted model answered.

## Pros and Cons of the Options

### Filter the listing by plan, and narrow it to a chosen list

* Good, because the list is short and usable, and requests keep working.
* Bad, because the plugin subclasses dsh's adapter.

### Filter the served models themselves

* Good, because it needs no adapter subclass.
* Bad, because an agent using a model left out of the list would fail with an unknown model.

### Keep listing every model, and only let the user choose

* Good, because it needs no plan reading.
* Bad, because the picker would still offer models Command Code refuses.

## More Information

The plan ranking, the categories each plan includes, and the plan names follow Command Code's CLI (`command-code` 1.93.5), read but not run.
