---
number: 39
title: Bundle a Sakura AI Engine provider for its Foundation Model Free Plan
status: accepted
date: 2026-12-17
---

# Bundle a Sakura AI Engine provider for its Foundation Model Free Plan

## Context and Problem Statement

Sakura AI Engine (さくらのAI Engine), Sakura Internet's inference API, has a Foundation Model Free Plan (基盤モデル無償プラン) that allows 3,000 Chat Completions requests per month across its models, resetting each month; past the allowance, requests are rate limited until it resets. The plan is Japanese, and the service's name is Japanese, but paseo-harness is released globally, so the provider and its labels should be English.

The service speaks OpenAI Chat Completions (`/v1/chat/completions`), OpenAI Responses (`/v1/responses`), and Anthropic Messages (`/v1/messages`) at `https://api.ai.sakura.ad.jp/v1`, with an account token (`<UUID>:<secret>`) as a bearer credential. Only Chat Completions documents per-model tools, vision, reasoning controls, and `max_tokens` limits, and the Responses API does not yet support images or multi-turn conversation. The manual lists ten free-plan chat models, of which six support tool calls, with per-model context windows (4,096 to 1,048,575 tokens), a 32,000-token `max_tokens` cap for the tool-capable models, and different reasoning controls: `gpt-oss-120b` takes only `low`, `medium`, and `high`; `gemma-4-31B-it` defaults to reasoning off and enables it with an effort; `Qwen3.6-35B-A3B` and `DeepSeek-V4.1-Flash-1017` accept `none` to disable reasoning; `Kimi-K2.7-Code` takes no `reasoning_effort`; and `GLM-5.3-Flash` cannot disable reasoning. The service also answers an undocumented `GET /v1/models` with the IDs the key may call, including embedding and transcription models, but the API reports no remaining request count; the control panel shows it.

How should paseo-harness offer Sakura AI Engine?

## Decision Drivers

* One built-in provider, in English, should work with the free plan's account token without hand-editing the profile.
* Every listed model should work as a coding agent, so it must support tool calls and expose its real context window and image support.
* Reasoning controls should follow each model's documented behavior, rather than sending parameters that error or mix reasoning into the answer.
* Preview models can change or be withdrawn, so the model list should narrow to what the key can call when that is readable.
* The provider should use the existing route machinery, proxy marking, and model picker used by other bundled providers.

## Considered Options

* A bundled `llm-sakura-ai-engine` plugin on dsh's pi-ai adapter, as Command Code and Experiential Labs are
* Only documenting a custom OpenAI-compatible provider for users to add by hand
* Adding the provider to pi-ai's catalog

## Decision Outcome

Chosen option: "A bundled `llm-sakura-ai-engine` plugin on dsh's pi-ai adapter", because it gives the service one named, English provider with the correct limits, tools, and reasoning behavior for each model.

* The Bundle adds `llm-sakura-ai-engine` (`@supermomonga/paseo-harness-bundle/sakura-ai-engine`): the route `sakura-ai-engine` with display name "Sakura AI Engine" and settings `apiKeyEnv` (default `SAKURA_AI_ENGINE_API_KEY`), `models` (the chosen models, as in ADR 20), and `retryPolicy`. It shares `pi-route.ts` with Command Code and Experiential Labs: registration, the listing that waits for the catalog, key resolution, and the proxy mark of ADR 26.
* The route serves the six tool-capable free-plan models, using English display names and the manual's specifications:
  * `gpt-oss-120b` (GPT-OSS 120B), 131,072 context, text only (the API ignores images);
  * `preview/gemma-4-31B-it` (Gemma 4 31B IT), 262,144 context, text and image, reasoning off by default, `low`/`medium`/`high` enable it;
  * `preview/Qwen3.6-35B-A3B` (Qwen3.6 35B-A3B), 262,144 context, text and image, `none` disables reasoning, `low`/`medium`/`high` levels;
  * `preview/Kimi-K2.7-Code` (Kimi K2.7 Code), 262,144 context, text and image, reasoning always on, no `reasoning_effort`;
  * `preview/GLM-5.3-Flash` (GLM-5.3 Flash), 1,048,575 context, text and image, reasoning always on, `low`/`medium`/`high` levels;
  * `preview/DeepSeek-V4.1-Flash-1017` (DeepSeek V4.1 Flash 1017), 1,048,575 context, text and image, `none` disables reasoning, `low`/`medium`/`high` levels.
  All use Chat Completions with `max_tokens` as the output cap field, no `store`, no developer role, no strict tool schemas, and a 32,000-token output limit. Models without tool calls (`llm-jp-3.1-8x13b-instruct4`, `preview/Phi-4-mini-instruct-cpu`, `preview/Qwen3-0.6B-cpu`, `preview/Qwen3-VL-30B-A3B-Instruct`), the paid-only WebLab model, and closed models are left out.
* With a key, the route reads `GET /v1/models`, caches the known IDs for an hour in the Harness Home, and serves only those in the manual's order. Without a key or a readable list, it serves the documented free-plan models. The Models tab's model picker uses the same list, through the `route.models` admin action.
* Reasoning levels map to `thinkingLevelMap`: `off` sends `reasoning_effort: "none"` only where the manual says that disables reasoning; models that cannot disable reasoning have no `off` level; Kimi offers no reasoning levels and never sends `reasoning_effort`.
* The Models tab treats the route like the other bundled catalog routes: listed once it has a key or customized settings, with the key, the proxy, the retry policy, and the model picker; the endpoint is fixed, so there is no Base URL field.
* A usage source lists Sakura AI Engine in Paseo's Usage view with the plan label `Free`, the account label "Foundation Model Free Plan", and a detail row naming the 3,000 monthly chat requests. It reads no quota from the service, because the API reports no used request count; that count stays in Sakura's control panel, and no window is invented. The account is discovered while the route's key is configured (read from `credentials.describe`, which now also describes the Sakura key). A 429 from the service reaches dsh's retry and Model Router handling like any other rate limit.
* README, OVERVIEW, and the Chinese OVERVIEW name the provider in English and describe its key and model list.

### Consequences

* Good, because the free plan's tool-capable models work with their documented limits, image support, and reasoning controls, through one English provider.
* Good, because the model list follows the key's `/v1/models` and can be narrowed in the Models tab, while still working offline from the manual's list.
* Good, because Paseo's Usage view shows the provider with its plan name "Free", as it shows Command Code's plan name.
* Bad, because the model specifications are a hand-maintained table that must follow the manual, and preview models can be withdrawn or renamed without notice.
* Bad, because `/v1/models` is undocumented and the service publishes no usage endpoint, so the monthly request count cannot be shown in Paseo, only the plan name and allowance.
* Bad, because the API's per-model reasoning behavior differs from pi-ai's usual conventions; a model that cannot disable reasoning still has no `off` level.

### Confirmation

Unit tests cover parsing `/v1/models`, filtering to the known tool-capable models in the manual's order, building pi-ai models with the Chat Completions compatibility flags, each model's reasoning-level map, and the usage report's Free plan label. The end-to-end test starts the real dsh with the embedded Bundle and checks that the `sakura-ai-engine` route registers and that its model picker action lists the six models. The live API was not exercised with a token in this change.

## Pros and Cons of the Options

### A bundled plugin on dsh's pi-ai adapter

* Good, because it reuses dsh's request handling, the existing route machinery, proxy marking, and model picker.
* Good, because each model's reasoning controls and limits are represented correctly.
* Bad, because the model table must be maintained by hand.

### A custom OpenAI-compatible provider added by hand

* Good, because it needs no code.
* Bad, because the user must know each model's context window, image support, and reasoning quirks, and the free-plan models are not discoverable in English.

### Adding it to pi-ai's catalog

* Good, because it would be available to every dsh profile.
* Bad, because pi-ai does not accept third-party providers at runtime, and the pi-ai catalog lives outside this repository.

## More Information

Sakura AI Engine's plans and model prices are at https://ai.sakura.ad.jp/sakura-ai/ai-engine/, and the inference API at https://manual.sakura.ad.jp/api/cloud/portal/ai-engine-inference-api/index.html. Per-model context windows, vision and tool support, reasoning controls, and API differences are at https://manual.sakura.ad.jp/cloud/ai-engine/chat-models.html. The undocumented `/v1/models` endpoint and its response shape follow the community `llm-sakura` plugin and a published verification against the live API; no code was copied from them.
