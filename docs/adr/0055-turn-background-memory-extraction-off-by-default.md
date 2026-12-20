---
number: 55
title: Turn background memory extraction off by default
status: accepted
date: 2026-12-20
links:
- target: 40
  kind: amends
- target: 42
  kind: supersedes
---

# Turn background memory extraction off by default

## Context and Problem Statement

ADR 42 made **Auto-save memories** on by default. Every eligible completed turn then makes an extra model request on the session's current Route and spends its quota. The user now wants it off by default again, without removing the switch or overriding an explicit saved choice.

## Decision Drivers

* A new install, a missing `settings.json`, and an unreadable or corrupt settings file should report extraction off.
* A user who has already saved an explicit on or off choice must keep it.
* The switch stays where it is, on the Memory tab and in `/memory`, with the same extraction behavior, cost, and mode-skip rules.

## Considered Options

* Change the shared default of `autoExtractEnabled` back to `false`
* Remove automatic extraction from the plugin
* Keep the default on and ask users to turn it off

## Decision Outcome

Chosen option: "Change the shared default of `autoExtractEnabled` back to `false`", because the Provider Plugin store, the Bundle, and the Memory panel read one `DEFAULT_MEMORY_SETTINGS`, so the default and the switches stay consistent.

* `DEFAULT_MEMORY_SETTINGS.autoExtractEnabled` is `false`. A missing `settings.json`, an unreadable or corrupt settings file, and a new install all report extraction off. A saved `true` stays on.
* The switch copy on the Memory tab and in `/memory`, the README, the OVERVIEW pages, and their Chinese copy call extraction off by default and say that it can be turned on.
* The Bundle and the Provider Plugin keep skipping extraction in Ask and Read only modes, for child agents, and when auto memory is off. End-to-end tests that exercise extraction write `autoExtractEnabled: true` to their Harness Home; the other end-to-end tests rely on the default and see only their scripted model requests.

### Consequences

* Good, because completed turns make no extra model request or quota use unless the user turns extraction on.
* Bad, because a new user does not get memories extracted until they find and turn on the switch.

### Confirmation

The memory store tests read the default, a corrupt settings file, the Memory panel view, and the global switch as off, while an explicit `true` stays on. The extraction end-to-end tests write `autoExtractEnabled: true` and save topics, and the other end-to-end tests make no extraction requests.

## Pros and Cons of the Options

### Change the shared default of `autoExtractEnabled` back to `false`

* Good, because the Bundle, the Provider Plugin stores, and the panels share it.
* Good, because an explicit true keeps working.
* Bad, because existing installs without a saved value stop making extraction requests after the update.

### Remove automatic extraction from the plugin

* Good, because it would never spend quota in the background.
* Bad, because users who want automatic extraction could not turn it on.

### Keep the default on and ask users to turn it off

* Good, because no behavior changes.
* Bad, because it keeps spending quota on eligible turns for users who do not want it.

## More Information

This supersedes ADR 42 and restores ADR 40's rule that background extraction is off by default. ADR 40's store, tools, prompt sections, logging, and mode rules and ADR 53's edit operations and range cursor remain in force.
