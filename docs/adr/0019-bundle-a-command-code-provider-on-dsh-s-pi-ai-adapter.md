---
number: 19
title: Bundle a Command Code provider on dsh's pi-ai adapter
status: accepted
date: 2026-11-30
links:
- target: 18
  kind: amends
- target: 20
  kind: amendedby
- target: 27
  kind: amendedby
- target: 44
  kind: amendedby
---

# Bundle a Command Code provider on dsh's pi-ai adapter

## Context and Problem Statement

Command Code's subscription plans (GOAT, Pro, Max, Team) serve many models through one provider API (`https://api.commandcode.ai/provider/v1`). Claude models speak Anthropic Messages; the others speak OpenAI Chat Completions or Responses. The user had declared two hand-written `llm-pi-ai` routes (`commandcode` and `commandcode-zdr`, the latter sending `x-cmd-zdr: 1`), each with one protocol and a hand-typed model list.

A `llm-pi-ai` route has one protocol for all its models, pi-ai ships no Command Code catalog, and `llm-pi-ai` offers no way for another plugin to add catalog providers. It does export its adapter, `PiAiAdapter`, which serves any route given a pi-ai provider object, and pi-ai providers may give each model its own protocol. Command Code publishes a client catalog at `GET /provider/v1/models?view=client`, without authentication, that lists per model its input types, reasoning levels, output cap, pricing, minimum plan, visibility, and whether it supports zero data retention (ZDR). The community extension `pi-commandcode-provider` (MIT) shows the protocol choice and the usage endpoints.

How should paseo-harness offer Command Code?

## Decision Drivers

* Every model should work with its own protocol, with the levels and input types Command Code declares.
* The model list should follow Command Code without hand edits.
* ZDR should apply where it can, and optionally hide models that cannot honour it.
* Requests should go through dsh's own adapter, so they behave like dsh's other routes.

## Considered Options

* A dsh plugin in the Bundle that registers a `commandcode` route served by `PiAiAdapter`
* Pre-declared `llm-pi-ai` routes shipped in the Bundle's patch
* A new dsh adapter written from scratch

## Decision Outcome

Chosen option: "A dsh plugin in the Bundle that registers a `commandcode` route served by `PiAiAdapter`", because it reuses dsh's request handling while letting each model choose its protocol from Command Code's own catalog.

* The Bundle adds the plugin `llm-commandcode` (`@supermomonga/paseo-harness-bundle/commandcode`) to the profile. It registers the route `commandcode`, a configurable-provider directory entry whose whole settings section is the profile, and settings: `apiKeyEnv` (default `COMMANDCODE_API_KEY`, also trying `COMMAND_CODE_API_KEY`), `zdr` (default on: send `x-cmd-zdr: 1` to ZDR-capable models), `zdrOnly` (default off: list only ZDR-capable models), and `retryPolicy`.
* Models come from the client catalog joined with the plain listing's supported endpoints, cached in the Harness Home and refreshed after Command Code's `refreshAfterSeconds`. Hidden models are left out. Claude models use Anthropic Messages at `/provider`; the others use Chat Completions at `/provider/v1`. Reasoning levels become pi-ai's thinking-level map, each level sent under its own name.
* The plugin registers nothing when another plugin already owns `commandcode`, and logs why, so a hand-written route never stops dsh. The user's hand-written `commandcode` and `commandcode-zdr` routes were removed after a backup; agents that used `commandcode-zdr` models switch to the same model IDs under `commandcode`.
* Command Code's subscription usage joins ADR 18: `/alpha/whoami`, then `/alpha/billing/credits` (5-hour and weekly windows, and remaining credits) and `/alpha/billing/subscriptions` (the plan).
* The Models tab treats the route like the official DeepSeek route: listed once it has a key or customized settings, editable for the key, the two ZDR settings, and the retry policy, with models following the catalog.

### Consequences

* Good, because every Command Code model is available with the right protocol, levels, and input types, and follows Command Code's catalog.
* Good, because ZDR follows each model's declared support instead of a route-wide header.
* Bad, because the plugin depends on `PiAiAdapter`'s options and on an undocumented client catalog, which can change with either release.
* Bad, because only Chat Completions and Anthropic Messages are used; models whose quirks need the Responses API are not specially handled.

### Confirmation

Unit tests cover reading the catalog, building pi-ai models (protocol, base URL, levels, ZDR header, ZDR-only filtering), and reading usage. Against the live service, Paseo listed 105 models (90 with ZDR-only), a DeepSeek model over Chat Completions and a Claude model over Anthropic Messages both answered, and the usage reading showed the GOAT plan, credits, and both windows, refreshed after the responses.

## Pros and Cons of the Options

### A Bundle plugin on `PiAiAdapter`

* Good, because it reuses dsh's adapter and follows Command Code's catalog.
* Bad, because it relies on dsh-llm-pi-ai's exported adapter options.

### Pre-declared `llm-pi-ai` routes

* Good, because it needs no code.
* Bad, because one protocol per route splits Claude from the rest, and the model list stays hand-written.

### A new adapter from scratch

* Good, because it depends on nothing internal.
* Bad, because it would reimplement dsh's request, replay, and error handling.

## More Information

Command Code's provider API is documented at https://commandcode.ai/docs/provider. The protocol choice and usage endpoints follow https://github.com/patlux/pi-commandcode-provider; no code or tables were copied from it.
