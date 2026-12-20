---
number: 54
title: Bundle a Fireworks Nexus route with its plan usage
status: accepted
date: 2026-12-20
links:
- target: 56
  kind: amendedby
---

# Bundle a Fireworks Nexus route with its plan usage

## Context and Problem Statement

Fireworks Nexus is a separate product and account from the Fireworks platform: its keys come from `nexus.fireworks.ai`, its main model is Nexus Auto (`auto`), and its plans include monthly and 5-hour usage windows. Nexus shares the Fireworks inference endpoints (`https://api.fireworks.ai/inference` and `/inference/v1`) and the `auto` model works on the Anthropic Messages, OpenAI Chat Completions, and OpenAI Responses APIs. dsh's built-in `fireworks` provider serves the Fireworks platform's fixed pi-ai catalog with `FIREWORKS_API_KEY`, so it neither lists `auto` nor reads Nexus usage and would share the platform key reference with a Nexus setup.

## Decision Drivers

* Nexus should be its own Route with its own key reference, leaving the built-in `fireworks` Route and `FIREWORKS_API_KEY` for the Fireworks platform, as Mistral Vibe keeps its Vibe budget separate from Mistral (ADR 41).
* Nexus Auto should always be available, while open models should follow the account's Nexus plan and Fireworks' coding catalog rather than a hand-maintained list.
* Every served model should keep the protocol, limits, input types, and reasoning levels the built-in Fireworks provider uses, through dsh's pi-ai adapter.
* Usage should follow Nexus's plan tier and its monthly and 5-hour windows, so Paseo's Usage view, the context-window popup, and Model Routers rest the Route when the plan pauses.

## Considered Options

* A bundled `llm-fireworks-nexus` plugin on dsh's pi-ai adapter with its own key reference, model catalog, and usage reading
* Pointing the built-in `fireworks` route at Nexus with `auto` and the Nexus key
* A custom OpenAI-compatible provider configured by hand

## Decision Outcome

Chosen option: "A bundled `llm-fireworks-nexus` plugin on dsh's pi-ai adapter with its own key reference, model catalog, and usage reading", because it keeps the platform and Nexus key references separate and follows Nexus's plan, coding catalog, and usage without hand edits.

* The Bundle adds `llm-fireworks-nexus` (`@supermomonga/paseo-harness-bundle/fireworks-nexus`): the Route `fireworks-nexus` with display name "Fireworks Nexus" and settings `apiKeyEnv` (default `FIREWORKS_NEXUS_API_KEY`, no fallback to `FIREWORKS_API_KEY`), `models` (the chosen models, as in ADR 20), and `retryPolicy`. It shares `pi-route.ts` with the other bundled Routes: registration, key resolution, the proxy mark of ADR 26, and the listing that waits for the catalog.
* Nexus Auto (`auto`) is always served as "Nexus Auto", with a 1,048,575-token context window, 131,072 output tokens, text and image input, and reasoning levels low, medium, high, xhigh, and max. Known Fireworks models keep the wire, compatibility flags, limits, prices, and reasoning levels from pi-ai's installed Fireworks catalog (Anthropic Messages at `/inference`, Chat Completions at `/inference/v1`); Nexus Auto and models pi-ai does not yet know use Chat Completions at `/inference/v1` with `max_tokens`, `reasoning_effort`, and no `store`.
* Open models come from `GET /v1/serverless/models?use_cases=coding` (paginated): standard rows give the bare model IDs, while their `aliases` and `usage_identifier` routers become their own IDs (`glm-latest`, `glm-fast-latest`, `deepseek-v4p1-flash-1017-ultrafast`, and so on). The account's plan comes from `GET /verifyApiKey` (account header) and `GET /v1/accounts/{account}/nexusPlans`. A PRO or TEAMS plan without `allowModelChoice`, or an unread plan, serves only Nexus Auto; Enterprise, another plan, or a plan with `allowModelChoice` serves the catalog models too. The catalog and plan are cached per key in the Harness Home for 15 minutes; a failed read keeps the cached copy, and without a key only Nexus Auto is listed.
* Usage (ADR 18) adds the `fireworks-nexus` source. It reads the key's account from `/verifyApiKey`, finds the user by the developer email, then reads `nexusPlanUsage` and `nexusPlans`. The monthly and 5-hour rolling windows come from `monthly` and `rollingWindow` (`usedPercent`, `endTime`), the plan label is Pro, Team, or Enterprise, and a reached limit is marked limiting unless overage is active.
* The Models tab treats the Route as a bundled catalog Route: listed once it has a key or customized settings, editable for the key, proxy, retry policy, and model picker, with no Base URL field. Paseo's catalog revision follows the cached key, plan, and model IDs.
* README, OVERVIEW, and the Chinese OVERVIEW name the Route in English and describe its key, models, and usage.

### Consequences

* Good, because Nexus works with its own key and Route while the built-in `fireworks` Route keeps `FIREWORKS_API_KEY` for the platform.
* Good, because Nexus Auto is always present and open models follow the plan and Fireworks' coding catalog, with the same protocols and limits as dsh's Fireworks provider.
* Good, because Nexus's plan tier, monthly window, and 5-hour window appear in Paseo's Usage view, the context-window popup, and Model Router rest decisions.
* Bad, because the serverless catalog's shape, the plan's `allowModelChoice` flag, and the usage endpoints are undocumented and can change without notice.
* Bad, because pi-ai's Fireworks catalog can lag behind Fireworks' newest models; those models fall back to Chat Completions, a 131,072-token output cap capped by the context window, and only low, medium, and high reasoning levels until pi-ai lists them.

### Confirmation

Unit tests cover reading the plan and plan gating, the coding catalog with aliases and mode routers, pricing and capabilities, the pi-ai models (Nexus Auto, known Fireworks models, and unknown models), and the usage windows. The end-to-end test starts dsh with the embedded Bundle and checks that the `fireworks-nexus` Route registers and lists Nexus Auto when the catalog is off. Against the live gateway, the stored `FIREWORKS_NEXUS_API_KEY` answered `/verifyApiKey`, `nexusPlans`, `nexusPlanUsage`, the coding catalog, and a Chat Completions request to `auto`; the request reported the routed model and reasoning content.

## Pros and Cons of the Options

### A bundled plugin on dsh's pi-ai adapter

* Good, because it reuses dsh's request handling, the existing Route machinery, proxy marking, and Models tab.
* Good, because it can follow Nexus's plan, catalog, and usage and keep the platform Route separate.
* Bad, because it depends on undocumented catalog, plan, and usage endpoints.

### Pointing the built-in `fireworks` route at Nexus

* Good, because it needs no new Route code.
* Bad, because it would replace the platform provider and share its key reference, and its fixed pi-ai catalog still would not serve `auto` or read Nexus usage.

### A custom OpenAI-compatible provider configured by hand

* Good, because it needs no Bundle code.
* Bad, because users must enter `auto` and every open model by hand, lose each model's protocol, limits, and reasoning levels, and get no usage reading.

## More Information

Fireworks Nexus is documented at https://docs.fireworks.ai/nexus, with its APIs and SDKs at https://docs.fireworks.ai/nexus/apis-and-sdks, plans at https://docs.fireworks.ai/nexus/plans, and open models at https://docs.fireworks.ai/nexus/open-models. The DeepSeek Harness setup and the plan and usage endpoints follow the Nexus CLI (`https://github.com/fw-ai-external/nexus-cli`); no code was copied from it.
