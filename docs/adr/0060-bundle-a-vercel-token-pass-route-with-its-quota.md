---
number: 60
title: Bundle a Vercel Token Pass route with its quota
status: accepted
date: 2026-12-21
---

# Bundle a Vercel Token Pass route with its quota

## Context and Problem Statement

Vercel Token Pass is a monthly subscription on AI Gateway for featured open-weight models. Token Pass costs $5 per team per month and covers up to $100 of list-price usage with a fixed 5-hour window capped at 20% of the monthly allowance; Token Pass Plus costs $20 and covers up to $200 with no 5-hour window. Token Pass includes zero data retention. Any AI Gateway credential can spend it: standard keys fall back to AI Gateway Credits after the pass runs out, while Token Pass-scoped keys stop with a 429 until the 5-hour window resets or a 403 until the next billing period. AI Gateway's `GET /v1/credits` returns the team's AI Gateway balance and a `token_pass` object with remaining credit, a monthly reset time, and the current 5-hour window.

dsh's built-in `vercel-ai-gateway` provider already serves AI Gateway's full pi-ai catalog over Anthropic Messages with `AI_GATEWAY_API_KEY`, including the featured Token Pass models and fast variants that Token Pass does not cover. It has no Token Pass-specific model list, key reference, or quota reading, so using it does not give a Token Pass user a clear boundary between the subscription and AI Gateway Credits.

## Decision Drivers

* Token Pass should be its own Route with a curated list of the featured models, so a user does not accidentally choose a non-featured or fast variant that bills AI Gateway Credits.
* The Route should keep its own key reference, so a Token Pass-scoped key can cap spending without breaking the built-in `vercel-ai-gateway` Route.
* Every model should keep the wire, compatibility flags, limits, input types, and reasoning levels of dsh's built-in Vercel AI Gateway provider, through dsh's pi-ai adapter.
* Usage should read Token Pass's monthly allowance and 5-hour window, so Paseo's Usage view, the context-window popup, and Model Routers rest the Route when the pass is limited.
* Vercel publishes the featured model list in its documentation, not through an API, so the list has to be maintained with the Route.

## Considered Options

* A bundled `llm-vercel-token-pass` plugin on dsh's pi-ai adapter with its own key reference, fixed featured model list, and usage reading
* Adding a quota source only to dsh's built-in `vercel-ai-gateway` provider
* A custom OpenAI-compatible provider configured by hand

## Decision Outcome

Chosen option: "A bundled `llm-vercel-token-pass` plugin on dsh's pi-ai adapter with its own key reference, fixed featured model list, and usage reading", because it gives Token Pass a clear model and billing boundary while keeping the built-in `vercel-ai-gateway` Route for the full AI Gateway catalog.

* The Bundle adds `llm-vercel-token-pass` (`@supermomonga/paseo-harness-bundle/vercel-token-pass`): the Route `vercel-token-pass` with display name "Vercel Token Pass" and settings `apiKeyEnv` (default `VERCEL_TOKEN_PASS_API_KEY`), `models` (the chosen models, as in ADR 20), and `retryPolicy`. It shares `pi-route.ts` with the other bundled Routes: registration, key resolution, the proxy mark of ADR 26, and the listing.
* The Route serves the eight models Vercel documents for Token Pass: `moonshotai/kimi-k3`, `moonshotai/kimi-k3.1-pro`, `zai/glm-5.3`, `zai/glm-5.3-flash`, `deepseek/deepseek-v4.1-flash`, `deepseek/deepseek-v4.1-flash-1017`, `deepseek/deepseek-v4.1-flash-1214`, and `amazon/ergo-1.0`. Each keeps the Anthropic Messages wire and compatibility flags from pi-ai's installed `vercel-ai-gateway` catalog; `deepseek/deepseek-v4.1-flash-1214`, which pi-ai does not list, uses the same wire with a local fallback. Context windows, output caps, image input, and reasoning efforts follow Vercel's current catalog, with `thinkingLevelMap` exposing only the levels each model offers.
* The featured list is static because Vercel exposes no API for it. The Route does not fetch or cache a model catalog; adding or removing a featured model is a Bundle change. Without a key the Route is not listed in the Models tab, as with the other bundled Routes.
* Usage (ADR 18) adds the `vercel-token-pass` source. It reads `GET https://ai-gateway.vercel.sh/v1/credits` with the stored key and the Route's proxy mark. The monthly window comes from `token_pass.granted` and `remaining` with `resets_at`; when `granted` is absent, the documented 20% window limit recovers the monthly allowance, and without a readable percentage the remaining pass credit is shown in dollars. The 5-hour window comes from `token_pass.window` (`limit`, `used`, `resets_at`) and is omitted for Token Pass Plus or when no window is active. A reached limit is marked limiting. A team without Token Pass shows its AI Gateway Credits balance instead. The API does not expose the tier, so no plan label is guessed.
* The Models tab treats the Route as a bundled catalog Route: listed once it has a key or customized settings, editable for the key, proxy, retry policy, and model picker, with no Base URL field. Paseo's catalog revision needs no cached catalog entry because the model list is fixed.
* README, OVERVIEW, and the Chinese OVERVIEW name the Route in English and describe its key, featured models, and usage.

### Consequences

* Good, because Token Pass has a dedicated model list and key reference while the built-in `vercel-ai-gateway` Route keeps `AI_GATEWAY_API_KEY` for the full gateway.
* Good, because the monthly allowance and 5-hour window appear in Paseo's Usage view, the context-window popup, and Model Router rest decisions.
* Good, because the models keep the same Anthropic Messages wire and compatibility flags as dsh's built-in Vercel provider, with reasoning levels narrowed to what Vercel lists.
* Bad, because the featured model list is hand-maintained and can lag Vercel's changes until the Bundle is updated.
* Bad, because `token_pass.granted` is not documented, so the monthly percentage depends on it or on the 20% window rule; Token Pass Plus without `granted` can only show the remaining credit in dollars.
* Bad, because a standard AI Gateway key still falls back to AI Gateway Credits after Token Pass runs out. The Route marks the pass limited and Model Routers rest it, but the serving request itself may bill credits unless the user supplies a Token Pass-scoped key.
* Bad, because the new Route duplicates the built-in `vercel-ai-gateway` endpoint and key type, so users of both see two Routes for the same gateway.

### Confirmation

Unit tests cover the featured model order, the pi-ai models for installed and fallback entries, their reasoning-level maps, and the credits answer's monthly window, 5-hour window, Token Pass Plus, limiting, and credit fallbacks. The end-to-end test starts dsh with the embedded Bundle and checks that the `vercel-token-pass` Route registers and lists the eight models. The live credits API was not exercised because no Vercel key was available; the response shape follows Vercel's REST API reference and the documented Token Pass fields.

## Pros and Cons of the Options

### A bundled plugin on dsh's pi-ai adapter

* Good, because it reuses dsh's request handling, the existing Route machinery, proxy marking, and Models tab.
* Good, because it can curate Token Pass models, keep a separate key, and read Token Pass usage without changing the built-in Vercel provider.
* Bad, because the featured list and the undocumented `granted`/window fields have to be maintained.

### Adding a quota source only to the built-in `vercel-ai-gateway` provider

* Good, because it needs no new Route code.
* Bad, because the built-in provider still lists non-featured models and fast variants that bill AI Gateway Credits, and shares `AI_GATEWAY_API_KEY` with any Token Pass-scoped key.

### A custom OpenAI-compatible provider configured by hand

* Good, because it needs no Bundle code.
* Bad, because users must enter every model by hand, lose each model's protocol, limits, and reasoning levels, and get no usage reading.

## More Information

Vercel Token Pass is documented at https://vercel.com/docs/ai-gateway/token-pass, with its models and routing at https://vercel.com/docs/ai-gateway/token-pass/models-and-routing and credits API at https://vercel.com/docs/ai-gateway/sdks-and-apis/rest-api#check-credit-balance. dsh's built-in Vercel provider and pi-ai's catalog supply the Anthropic Messages wire and compatibility flags.
