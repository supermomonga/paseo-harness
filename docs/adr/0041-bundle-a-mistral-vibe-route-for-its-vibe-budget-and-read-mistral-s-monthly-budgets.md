---
number: 41
title: Bundle a Mistral Vibe route for its Vibe budget and read Mistral's monthly budgets
status: accepted
date: 2026-12-18
links:
- target: 18
  kind: amends
- target: 46
  kind: amendedby
---

# Bundle a Mistral Vibe route for its Vibe budget and read Mistral's monthly budgets

## Context and Problem Statement

Mistral publishes two monthly budgets on an organization: a Vibe monthly budget for Vibe Code and an API monthly budget for the developer API. `GET https://api.mistral.ai/v1/billing/budget` reports both (`vibe_budget`, `api_budget`) with percentages, limits, reset times, and `payg_enabled`; `GET /v1/billing/subscription` reports the plan (`plan_name` such as `EDU`). A Mistral API key authenticates both and also calls models at `https://api.mistral.ai/v1/chat/completions`.

Mistral counts a request against the Vibe monthly budget only when it carries Vibe request metadata, such as the header `x-metadata: {"call_source":"vibe_code","call_type":"main_call"}`; the same key's plain API requests count against the API monthly budget. A live check on 2026-12-19 showed a request with that header raised only `vibe_budget`, and one without it raised only `api_budget`. Vibe also has its own model catalog, `GET /v1/model-catalog?surface=vibe-code`, whose models differ from `/v1/models` (for example, `zai-glm-5-4` is available to the API scope but rejected in the Vibe scope).

dsh's built-in `mistral` route lists the catalog models and sends plain Chat Completions requests, so it spends the API monthly budget; it has no metadata header and cannot spend the Vibe budget. The user wants to use the Vibe monthly budget from a Route and see both monthly budgets in the Models tab and Paseo's usage display (ADR 18).

## Decision Drivers

* Vibe-scope requests need their own header and model catalog; one Route has one set of headers and models.
* The built-in `mistral` route and its key reference should remain usable for API-scope requests.
* Both budgets should appear as separate usage readings and Model Router Routes, so one exhausted budget rests only its own Route (ADR 18, ADR 35).
* Keys stay in dsh's credential store, and the two Route key references should name their scopes separately.
* Models should follow the Vibe Code catalog without hand-editing, with a snapshot when the catalog cannot be read.

## Considered Options

* A bundled `llm-mistral-vibe` plugin on dsh's pi-ai adapter, with a `mistral-vibe` Route, and separate quota sources for the built-in `mistral` (API budget) and `mistral-vibe` (Vibe budget)
* Point the built-in `mistral` route at the Vibe budget with the metadata header, and read one budget
* A custom OpenAI-compatible provider configured only by hand, with no bundled catalog

## Decision Outcome

Chosen option: "A bundled `llm-mistral-vibe` plugin on dsh's pi-ai adapter, with a `mistral-vibe` Route, and separate quota sources for the built-in `mistral` (API budget) and `mistral-vibe` (Vibe budget)", because the budgets consume different requests and model scopes, and Route IDs drive Model Router rest decisions and Models tab usage.

* The Bundle adds `llm-mistral-vibe` (`@supermomonga/paseo-harness-bundle/mistral-vibe`): the Route `mistral-vibe` with display name "Mistral Vibe" and settings `apiKeyEnv` (default `MISTRAL_VIBE_API_KEY`, no fallback to `MISTRAL_API_KEY`), `models` (the chosen models, as in ADR 20), and `retryPolicy`. The key reference matches the Route's derived key name, which keeps the built-in `mistral` route's `MISTRAL_API_KEY` separate and prevents deleting this Route from removing that key.
* The Route uses OpenAI Chat Completions at `https://api.mistral.ai/v1` through dsh's pi-ai adapter, with the header `x-metadata: {"call_source":"vibe_code","call_type":"main_call"}`, `max_tokens` as the output cap field, no `store`, no developer role, no strict tools, and each model's reasoning levels from the Vibe catalog (`none` turns reasoning off).
* Models come from `GET /v1/model-catalog?surface=vibe-code`, cached by key for an hour in the Harness Home; the catalog's chat models that support tool calls are served in its order. A snapshot of the catalog read on 2026-12-19 serves without a key or a readable catalog. The Models tab's model picker uses the same list, and Paseo's model catalog revision follows the cached models.
* Usage (ADR 18) adds both sources. The built-in `mistral` source reads the profile in `llm-pi-ai.providers.mistral` (`MISTRAL_API_KEY` fallback) and reports `api_budget` as the API monthly budget; the `mistral-vibe` source reads the `llm-mistral-vibe` profile (`MISTRAL_VIBE_API_KEY` fallback) and reports `vibe_budget` as the Vibe monthly budget. Both read `/v1/billing/budget` and `/v1/billing/subscription` with the profile's key and proxy Route; `usage_percentage` is already a percentage, a reached budget is limited unless pay-as-you-go is enabled, and `plan_name` becomes the plan label (for example `EDU` as "Student"). The Models tab and Paseo's usage view then show both, and Model Routers rest only the Route whose budget is reached.

### Consequences

* Good, because Vibe-scope requests spend the Vibe monthly budget and API-scope requests spend the API monthly budget, and each has its own model list.
* Good, because Model Routers and the Models tab see the two budgets separately through Route IDs.
* Bad, because Vibe metadata and the Vibe Code catalog are undocumented and can change without notice.
* Bad, because the Vibe catalog does not state a model's output cap, so the Route uses dsh's 128,000-token default capped by the context window.
* Bad, because the snapshot must follow the Vibe catalog manually when the catalog cannot be read.

### Confirmation

Unit tests cover reading the Vibe Code catalog, building the pi-ai models with the metadata header and reasoning levels, reading both monthly budgets, plan labels, pay-as-you-go limits, and the catalog revision. The end-to-end tests check that the `mistral-vibe` Route is registered and lists the snapshot's models. Against the live API, the stored Vibe key's `/v1/model-catalog?surface=vibe-code` and `/v1/billing/*` answered, a request with the metadata header raised only `vibe_budget`, and one without it raised only `api_budget`.

## Pros and Cons of the Options

### A bundled plugin on dsh's pi-ai adapter with two budget sources

* Good, because it follows the Vibe catalog and route machinery, and separates the two budgets for the Models tab and Model Routers.
* Bad, because it depends on undocumented metadata and a catalog endpoint.
* Bad, because it adds another Route, plugin, and build file to the Bundle.

### Point the built-in `mistral` route at the Vibe budget

* Good, because it needs no new Route code.
* Bad, because one Route cannot choose the budget per request, so API-scope requests and the API budget reading are lost, and Vibe-scope models conflict with API-scope models.

### A hand-written custom provider with no bundled catalog

* Good, because it needs no Bundle code.
* Bad, because users must hand-maintain each model's context window, vision support, and reasoning levels, and the model picker cannot follow the Vibe catalog.

## More Information

Mistral's billing endpoints are documented as beta at https://docs.mistral.ai/api/endpoint/beta/billing. Vibe's API key documentation is at https://docs.mistral.ai/vibe/code/cli/api-keys-profiles. The Vibe metadata header and Vibe Code model scope were verified against the live API and community probes (`vibe-scope-models.md` gist by lqvp and the pi-mistral-vibe-usage extension). The two budgets and the effect of the metadata header match Mistral Vibe issue #1589 (https://github.com/mistralai/mistral-vibe/issues/1589) and magpie's `mistral_plan.go`. No code or tables were copied from them.
