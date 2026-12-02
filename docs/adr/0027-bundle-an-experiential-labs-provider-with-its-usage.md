---
number: 27
title: Bundle an Experiential Labs provider with its usage
status: accepted
date: 2026-12-02
links:
- target: 19
  kind: amends
---

# Bundle an Experiential Labs provider with its usage

## Context and Problem Statement

Experiential Labs is a gateway: one key (`xpl_…`, `EXPLABS_API_KEY` in its docs) reaches many vendors' models at `https://api.experientiallabs.ai`, over OpenAI Chat Completions and Responses (`/v1`), Anthropic Messages (`/v1/messages`, with the bare origin as the SDK base), and Gemini. `GET /v1/models` lists every model the key may call, with its context window, output cap, prices, and reasoning levels, but not its input types; the public catalog `GET /api/models?limit=1000` (no key, about 4 MB) gives names and input and output types. `GET /api/v1/credits` reports the plan (Free, Pro, Max, Ultra), the credit balance, the daily and billing-cycle allowances in credits, the Free plan's free-model day, and each included model's token windows (5 hours, day, week, month). No rate-limit headers are documented.

The user asked for the provider and its usage, as for Command Code (ADR 19).

## Decision Drivers

* Every model should speak a wire the gateway supports for it, with its own reasoning levels and input types.
* The model list should follow what the key may call, and stay short enough to choose from.
* The usage should show the plan, the balance, the allowances, and each included model's windows.

## Considered Options

* A bundled `llm-explabs` plugin on dsh's pi-ai adapter, as Command Code's
* A custom OpenAI-compatible provider on the Models tab, with usage only

## Decision Outcome

Chosen option: "A bundled `llm-explabs` plugin on dsh's pi-ai adapter, as Command Code's", as the user chose, because it gives each model its wire and levels and follows the key's models.

* The Bundle adds `llm-explabs` (`@supermomonga/paseo-harness-bundle/explabs`): the route `explabs` with settings `apiKeyEnv` (default `EXPLABS_API_KEY`), `models` (the chosen models, as in ADR 20), and `retryPolicy`. Command Code's route and this one share the route machinery (`pi-route.ts`): registration, the listing that waits for the catalog and shows the chosen models, key resolution, and the proxy mark of ADR 26.
* The key's models come from `/v1/models`, cached per key for 15 minutes; names and input types from the public catalog, cached for a day. Models that answer in no text, batch-only variants, and the gateway's decision models are left out; `:free`, `:fast`, and `:online` variants keep their base model's name with a suffix.
* Claude models speak Anthropic Messages at the origin; the rest Chat Completions at `/v1`. The gateway's levels map to pi-ai's, its `none` turning reasoning off.
* The Models tab treats the route as Command Code's: listed once it has a key, with the key, the proxy, the retry policy, and the model picker, which offers every model the key may call.
* Usage (ADR 18) reads `/api/v1/credits`: the plan label, the remaining credits, today's and the billing cycle's allowances, the free models' day, and each included model's token windows. Windows may now say they are detail: the included models' windows show in the dialog and Paseo's usage view but not in short summaries.

### Consequences

* Good, because the key's models work with their own wire and levels, and the usage shows every limit the gateway reports.
* Bad, because the response fields come from the documentation and were not yet read with a real key.
* Bad, because the public catalog is large, though read at most once a day.

### Confirmation

Unit tests cover joining the key's list with the public catalog (names, input types, levels, prices, left-out models, variants), the wire per model, the level map, and the usage reading, and that detail windows stay out of short summaries. The end-to-end tests run with the catalogs off. In Paseo without a key, the route was listed under Add provider, its usage read as not configured, and its model list as unavailable.

## Pros and Cons of the Options

### A bundled plugin, as Command Code's

* Good, because models follow the key, each with its wire and levels.
* Bad, because the plugin depends on the gateway's catalogs.

### A custom provider on the Models tab

* Good, because it needs no route code.
* Bad, because every model shares one wire and the list is fetched and edited by hand.
