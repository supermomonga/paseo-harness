---
number: 42
title: Make background memory extraction on by default
status: superseded
date: 2026-12-19
links:
- target: 40
  kind: amends
- target: 55
  kind: supersededby
---

# Make background memory extraction on by default

## Context and Problem Statement

ADR 40 made background extraction opt-in because it makes an extra model request after each completed turn and spends the session Route's quota. The user now wants **Auto-save memories** on by default without giving up the ability to turn it off. A user who has already saved an explicit on or off choice must keep it.

## Decision Drivers

* Auto-save memories should start on, and an explicit saved choice should still win.
* The switch stays where it is, on the Memory tab and in `/memory`, with the same cost and mode-skip behavior.

## Considered Options

* Change the shared default of `autoExtractEnabled` to `true`
* Have the Bundle ignore settings and always extract
* Turn extraction on only for new installs

## Decision Outcome

Chosen option: "Change the shared default of `autoExtractEnabled` to `true`", because the Provider Plugin store, the Bundle, and the Memory panel read one `DEFAULT_MEMORY_SETTINGS`, so the default and the switches stay consistent.

* `DEFAULT_MEMORY_SETTINGS.autoExtractEnabled` is `true`. A missing `settings.json`, an unreadable or corrupt settings file, and a new install all report extraction on. A saved `false` stays off.
* The switch copy on the Memory tab and in `/memory`, the README, the OVERVIEW pages, and their Chinese copy call extraction on by default and say that it can be turned off.
* The Bundle and the Provider Plugin still skip extraction in Ask and Read only modes, for child agents, and when auto memory is off. Existing end-to-end tests write `autoExtractEnabled: false` to their Harness Home so their scripted model sequences stay unchanged; the extraction test now relies on the default.

### Consequences

* Good, because a new user gets memories extracted without having to find and turn on the switch.
* Bad, because every eligible turn now spends an extra model request on the session Route until the user turns it off.

### Confirmation

The memory store tests read the default, a corrupt settings file, the Memory panel view, and the global switch as on, while an explicit `false` stays off. The extraction end-to-end test runs without a settings file and saves a topic. Other end-to-end tests write `autoExtractEnabled: false` and still see only their scripted model requests.

## Pros and Cons of the Options

### Change the shared default of `autoExtractEnabled` to `true`

* Good, because the Bundle, the Provider Plugin stores, and the panels share it.
* Good, because an explicit false keeps working.
* Bad, because existing installs without a saved value start making extraction requests after the update.

### Have the Bundle ignore settings and always extract

* Good, because extraction would always run.
* Bad, because the user could not turn it off.

### Turn extraction on only for new installs

* Good, because existing installs would not change.
* Bad, because the store cannot tell a new install from one whose settings file was never written, and it adds a second default path.

## More Information

This amends ADR 40's rule that background extraction is off by default. The request records, snapshot checks, mode skips, and Memory panel display stay as decided there.
