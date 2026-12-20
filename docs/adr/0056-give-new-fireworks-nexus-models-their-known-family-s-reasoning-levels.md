---
number: 56
title: Give new Fireworks Nexus models their known family's reasoning levels
status: accepted
date: 2026-12-20
links:
- target: 54
  kind: amends
---

# Give new Fireworks Nexus models their known family's reasoning levels

## Context and Problem Statement

Fireworks Nexus's coding catalog lists a model release, such as `deepseek-v4p1-flash-1214` and its `-ultrafast` router, before pi-ai's installed Fireworks catalog knows it. ADR 54 made every model pi-ai does not know fall back to low, medium, and high reasoning levels, so the 1214 family offered no Max even though the same family's `deepseek-v4p1-flash` and `-1017` entries in pi-ai offer Max, and other providers' DeepSeek V4.1 Flash 1214 models report Max.

## Decision Drivers

* A version refresh of a known Fireworks model should keep the reasoning levels its family already has, without waiting for a pi-ai release.
* A model with no known family keeps the existing low, medium, and high fallback.
* The Nexus catalog's own context window, input types, and prices stay in use, and an exact pi-ai catalog entry still takes precedence once pi-ai lists the model.
* No per-release model list is maintained by hand.

## Considered Options

* Keep the exact-match fallback and wait for pi-ai to list 1214
* Find the longest known Fireworks family prefix in pi-ai's catalog and reuse its reasoning levels
* Hardcode a reasoning-level override for DeepSeek V4.1 Flash 1214
* Upgrade pi-ai immediately so its Fireworks catalog includes 1214

## Decision Outcome

Chosen option: "Find the longest known Fireworks family prefix in pi-ai's catalog and reuse its reasoning levels", because it fixes 1214 and future version refreshes of any known family without a hand-maintained list or a dependency upgrade.

* `fireworksPiFamilyModel(id)` trims trailing hyphen-separated segments from a model ID until it finds a model or router in pi-ai's installed Fireworks catalog: `deepseek-v4p1-flash-1214` and `deepseek-v4p1-flash-1214-ultrafast` find `deepseek-v4p1-flash`.
* When `nexusPiModel` has no exact pi-ai match, it uses that family model's `thinkingLevelMap` if one exists, and otherwise keeps `nexusThinkingLevelMap` from the catalog entry's `efforts` (low, medium, high).
* Unknown models still use Chat Completions, the Nexus catalog's context window, input types, prices, and 131,072-token output cap. Only the reasoning levels come from the family.

### Consequences

* Good, because DeepSeek V4.1 Flash 1214 and its Ultra-fast router now offer the same Off, Low, High, and Max levels as the known DeepSeek V4.1 Flash family.
* Good, because any future Fireworks version suffix on a known family gets its levels automatically, while a model with no known family keeps the conservative fallback.
* Bad, because a new model is assumed to support its family's reasoning levels even if Fireworks changes them; once pi-ai lists the exact model, its own map takes over.

### Confirmation

A unit test parses the 1214 standard and Ultra-fast catalog rows and checks that both pi-ai models get the DeepSeek V4.1 Flash family's `thinkingLevelMap` with Max. Existing tests cover the exact-match known models and the low, medium, and high fallback for an unknown model with no known family.

## Pros and Cons of the Options

### Keep the exact-match fallback and wait for pi-ai to list 1214

* Good, because no code changes.
* Bad, because Nexus users cannot choose Max for 1214 until pi-ai releases a catalog update.

### Find the longest known Fireworks family prefix and reuse its reasoning levels

* Good, because it covers 1214 and future releases of known families with one general rule.
* Good, because exact pi-ai entries and the conservative fallback stay in place.
* Bad, because the family match assumes the new release keeps the same reasoning levels.

### Hardcode a reasoning-level override for DeepSeek V4.1 Flash 1214

* Good, because it is explicit for this release.
* Bad, because every new Fireworks release would need another entry.

### Upgrade pi-ai immediately so its Fireworks catalog includes 1214

* Good, because pi-ai would own the exact model metadata.
* Bad, because the installed pi-ai version is pinned with dsh's runtime and may not have the model yet.

## More Information

This amends ADR 54's consequence that models pi-ai does not yet know offer only low, medium, and high reasoning levels. The rest of ADR 54's Fireworks Nexus Route, catalog, plan, and usage decisions remain in force.
