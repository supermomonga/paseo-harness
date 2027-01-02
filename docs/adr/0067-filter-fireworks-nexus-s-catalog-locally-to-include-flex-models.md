---
number: 67
title: Filter Fireworks Nexus's catalog locally to include Flex models
status: accepted
date: 2027-01-02
links:
- target: 54
  kind: amends
---

# Filter Fireworks Nexus's catalog locally to include Flex models

## Context and Problem Statement

ADR 54 reads Nexus's coding catalog from `GET /v1/serverless/models?use_cases=coding`. Fireworks
added Flex routers, but the Flex rows carry no `use_cases` tag; only their base models' standard rows
are tagged `coding`. The server-side `use_cases=coding` filter therefore drops every Flex row, so
Paseo never lists `deepseek-v4p1-flash-1214-flex` and the other Flex models Nexus offers. Nexus CLI
stopped sending the filter and selects coding rows from the full catalog on the client.

## Decision Drivers

* Flex models should follow the account's Nexus plan without a hand-maintained model list.
* Non-coding models from the full catalog (embeddings, rerankers, and models outside Nexus's open
  model list) should stay out of the picker.
* The selection should match Nexus CLI's coding picker while keeping Paseo's behavior of listing
  every model it serves.
* A cached catalog must not keep serving the old filter's model list after the change.

## Considered Options

* Keep `use_cases=coding` and hardcode the Flex model IDs
* Fetch the full catalog and select coding rows locally, as Nexus CLI does
* Fetch both the filtered and unfiltered catalogs and merge the Flex rows

## Decision Outcome

Chosen option: "Fetch the full catalog and select coding rows locally, as Nexus CLI does", because it
follows Fireworks' tags and plan rather than a hand-maintained list.

* `fetchCatalogRows` calls `/v1/serverless/models` without `use_cases`, keeping pagination.
* `selectNexusCodingRows` keeps rows tagged `coding`, rows whose base model is coding-tagged when the
  row is Flex or an untagged Ultra-fast row, and router rows. It drops non-coding rows, untagged
  priority and Spot rows, and every Flex Spot row. When no row carries `use_cases` tags, it keeps all
  rows except Flex Spot, matching Nexus CLI's fallback.
* `parseNexusCatalog` runs this selection before building model facts. Flex and Flex Spot join
  `ROUTER_ONLY_MODES`, so a model listed only through them is never offered by its bare ID, and Flex
  router names end in " Flex".
* `FireworksNexusModel` marks Flex routers with `flex: true`. `availableModels` serves them only when
  `plan.allowModelChoice` is true; Auto-only plans already serve only Nexus Auto.
* Nexus CLI's picker hiding (`PICKER_HIDDEN_MODEL_SLUGS` and hidden tiers) is not ported: Paseo's
  model picker and chosen-model list are the only way to select a model, so hiding one would make it
  unreachable.
* The catalog cache format becomes 2 so a cached list from the filtered request is refetched.

### Consequences

* Good, because Flex routers now appear in Paseo when the Nexus plan allows choosing models.
* Good, because non-coding serverless models stay out of the picker and existing aliases, pricing,
  and reasoning levels keep working.
* Bad, because the full serverless listing is larger than the filtered one, and the selection now
  depends on Fireworks' `use_cases` tags and Nexus CLI's filtering rules.
* Bad, because Flex Spot routers remain unavailable in Paseo's picker.

### Confirmation

Unit tests cover selecting coding rows from a mixed catalog, Flex naming, pricing, plan gating, and
the no-tags fallback. The provider's catalog revision test follows the new cache format.

## Pros and Cons of the Options

### Keep `use_cases=coding` and hardcode the Flex model IDs

* Good, because the response stays small.
* Bad, because every Fireworks Flex release would need a code change.

### Fetch the full catalog and select coding rows locally

* Good, because it follows Fireworks' tags and Nexus's plan.
* Good, because it matches Nexus CLI's current behavior.
* Bad, because the full catalog can include non-coding models that the local filter must exclude.

### Fetch both catalogs and merge

* Good, because the coding filter remains server-side.
* Bad, because it makes two paginated requests and still needs local tag rules for Flex rows.

## More Information

The selection follows Nexus CLI's `selectCodingPickerModels` and `buildServerlessCatalogSnapshot` in
`packages/setup-cli/lib/fireworks/models.mjs`. The rest of ADR 54's Fireworks Nexus Route, catalog,
plan, and usage decisions remain in force.
