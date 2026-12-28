---
number: 61
title: Bundle a RouterPlus Pass route for its monthly allowance
status: accepted
date: 2026-12-28
---

# Bundle a RouterPlus Pass route for its monthly allowance

## Context and Problem Statement

RouterPlus is an LLM gateway with OpenAI-compatible and Anthropic-compatible APIs at
`https://api.routerplus.com`. RouterPlus Pass is a monthly subscription on the organization:
RouterPlus Pass costs $5 and includes $125 of usage, RouterPlus Pass Plus costs $10 and includes
$260, and RouterPlus Pass Max costs $50 and includes $1,500. A pass covers only DeepSeek V4.1
Flash 1214 (`deepseek/deepseek-v4.1-flash-1214`) and every API key in the organization uses it.
Requests the pass pays for report `usage.cost: 0`; pay-as-you-go continues from prepaid credit
after the allowance runs out unless it is turned off. The gateway meters a pass request at
DeepSeek's peak list price: $0.30 input, $0.006 cached input, and $1.20 output per million
tokens.

dsh's pi-ai catalog has no RouterPlus provider, and using a hand-written custom provider would
need the model's limits, protocol, reasoning levels, and metering rates entered by hand. The
Pass's model has no API key reference of its own, so it should not share a key reference with
any other RouterPlus route or provider.

## Decision Drivers

* RouterPlus Pass should be its own Route with its own key reference, `ROUTERPLUS_PASS_API_KEY`.
* The Route should serve only the model the Pass covers, with its real context window, output
  cap, image support, reasoning levels, and metering rates.
* Requests should use RouterPlus's OpenAI-compatible Chat Completions endpoint through dsh's
  pi-ai adapter, including its proxy marking and Models tab integration.
* Paseo's Usage view should name RouterPlus Pass and its allowance without inventing a used
  amount: RouterPlus's inference API reports no pass usage, only the console shows it.

## Considered Options

* A bundled `llm-routerplus-pass` plugin on dsh's pi-ai adapter with its own key reference, fixed
  model, and usage source
* A custom OpenAI-compatible provider configured by hand
* Adding RouterPlus to pi-ai's catalog

## Decision Outcome

Chosen option: "A bundled `llm-routerplus-pass` plugin on dsh's pi-ai adapter with its own key
reference, fixed model, and usage source", because it gives RouterPlus Pass a dedicated Route
with the model's measured and documented behavior without hand-editing a profile.

* The Bundle adds `llm-routerplus-pass` (`@supermomonga/paseo-harness-bundle/routerplus-pass`):
  the Route `routerplus-pass` with display name "RouterPlus Pass" and settings `apiKeyEnv`
  (default `ROUTERPLUS_PASS_API_KEY`), `models` (the chosen models, as in ADR 20), and
  `retryPolicy`. It shares `pi-route.ts` with the other bundled Routes: registration, key
  resolution, the proxy mark of ADR 26, and the listing.
* The Route serves `deepseek/deepseek-v4.1-flash-1214` as "DeepSeek V4.1 Flash 1214" over OpenAI
  Chat Completions at `https://api.routerplus.com/v1`. It has a 1,048,576-token context window,
  a 393,216-token output cap, text and image input, and reasoning levels off, low, high, and max
  (`off` sends `reasoning_effort: "none"`; the intermediate minimal, medium, and xhigh levels are
  not offered because the deployment treats them as other levels). Its cost rates follow the
  Pass's metering: $0.30 input, $0.006 cached input, and $1.20 output per million tokens. Its
  compatibility flags send `max_tokens`, no `store`, no developer role, and no strict tool
  schemas.
* The Pass model list is static because RouterPlus publishes the Pass's single model in its
  documentation, not through a key-specific catalog. Without a key the Route is not listed in
  the Models tab, as with the other bundled Routes.
* RouterPlus's inference API does not expose the Pass's used allowance or reset time, and
  management calls need a console session or a management key rather than an inference key.
  A usage source lists RouterPlus Pass in Paseo's Usage view with its plan label "Pass" and a
  detail row naming the three allowances and pointing to RouterPlus's console; it reads no
  quota and invents no window. The account is discovered while the Route's key is configured
  (read from `credentials.describe`, which now also describes the RouterPlus Pass key).
* The Models tab treats the Route as a bundled catalog Route: listed once it has a key or
  customized settings, editable for the key, proxy, retry policy, and model picker, with no Base
  URL field.
* README, OVERVIEW, and the Chinese OVERVIEW name the Route in English and describe its key,
  model, and usage.

### Consequences

* Good, because RouterPlus Pass works with its own key and Route, and requests spend the pass
  allowance instead of RouterPlus credit.
* Good, because the model's limits, image input, reasoning levels, and metering rates are set
  once and stay consistent with RouterPlus's documentation.
* Good, because Paseo's Usage view shows RouterPlus Pass and its allowance tiers.
* Bad, because the model list and limits are hand-maintained and can lag RouterPlus's changes
  until the Bundle is updated.
* Bad, because the gateway's API reports no pass usage, so the used allowance and reset time
  remain in RouterPlus's console rather than in Paseo.
* Bad, because the Route uses an inference key alone to reach the pass, so a key with a routing
  policy or set to use credit only would bill prepaid credit instead of the pass.

### Confirmation

Unit tests cover the Pass model's limits, cost, compatibility flags, and reasoning-level map.
The end-to-end test starts dsh with the embedded Bundle and checks that the `routerplus-pass`
Route registers, uses `ROUTERPLUS_PASS_API_KEY`, and lists its one model. Against the live
gateway, the stored `ROUTERPLUS_PASS_API_KEY` answered `/v1/chat/completions` for the model with
streaming, `reasoning_effort` values, tools, and image input, reported `usage.cost: 0` with a
`pass:` price snapshot in `/v1/usage`, and answered `/v1/key`.

## Pros and Cons of the Options

### A bundled plugin on dsh's pi-ai adapter

* Good, because it reuses dsh's request handling, the existing Route machinery, proxy marking,
  and Models tab.
* Good, because it can set the Pass's single model and metering rates without changing any
  other provider.
* Bad, because it depends on RouterPlus's documentation for the model's limits and reasoning
  behavior.

### A custom OpenAI-compatible provider configured by hand

* Good, because it needs no Bundle code.
* Bad, because users must enter the model's context window, output cap, image support, and
  reasoning levels by hand, and the usage source would not exist.

### Adding RouterPlus to pi-ai's catalog

* Good, because it would be available to every dsh profile.
* Bad, because pi-ai does not accept third-party providers at runtime, and the pi-ai catalog
  lives outside this repository.

## More Information

RouterPlus's overview is at https://app.routerplus.com/docs/overview, its Pass plans and
metering at https://app.routerplus.com/docs/pricing and https://app.routerplus.com/pass, its
chat API at https://app.routerplus.com/docs/api-chat-completions, and its usage API at
https://app.routerplus.com/docs/api-usage. The model's context window, output cap, image input,
and reasoning behavior were checked against the live Pass endpoint; the public catalog is
https://app.routerplus.com/api/models.json.
