---
number: 35
title: Route a model choice through Model Routers that fall back when a Route's quota or credit runs out
status: accepted
date: 2026-12-15
links:
- target: 18
  kind: amends
- target: 36
  kind: amendedby
- target: 52
  kind: amendedby
---

# Route a model choice through Model Routers that fall back when a Route's quota or credit runs out

## Context and Problem Statement

Several providers serve the same or similar models under separate plans: OpenCode Go and Command Code's GOAT plan both serve DeepSeek V4.1 Flash, each with its own 5-hour and weekly limits. When one plan's limit is reached, the user switches the agent's model by hand, and switches back when the limit resets. magpie offers this switching as a product. The user wants it in paseo-harness: named Model Routers, each a list of Routes (a provider and a model) in priority order, picked in the agent's model picker like a model. The first Route that can serve takes each request; when its quota or credit runs out, the next takes over, and when the first recovers, the Router goes back to it. Routers are edited on a new Model Router tab.

dsh has no such feature: an agent's model is one Route, and dsh's retry (dsh-llm-retry) only repeats the same request against the same Route.

How should paseo-harness switch an agent between Routes?

## Decision Drivers

* Switching must happen within one request, so a turn does not fail when a quota runs out mid-turn.
* The agent's conversation, compaction, and model picker should treat a Router as one model.
* What one agent learns about a used-up quota should spare every other agent the same failure.
* An authentication error or a broken request must still reach the user; a fallback must not hide it (the concern dsh states for its web service, and ADR 32 also follows).
* Each Route keeps its own retry policy from the Models tab.

## Considered Options

* A `router` provider route in dsh whose adapter dispatches each request to a Route
* Reselect the agent's Route in the Bundle after a failure
* Change the Paseo agent's model from the Provider Plugin after a failure

## Decision Outcome

Chosen option: "A `router` provider route in dsh whose adapter dispatches each request to a Route", because it is the only option that switches inside one request, and dsh sees one stable model.

**Routers.** The Bundle's `paseo-harness-router` row (a new Bundle entry point) registers a dsh LLM adapter for the provider route `router`; each Router is a model `router/<id>`. A Router has a name, an ID entered at creation and fixed afterwards (lowercase letters, digits, `.`, `_`, `-`), a return timing, and Routes, each switched on or off and with a reasoning level. Routes may be different models. A Route appears once in a Router; a Router cannot contain a Router. The Routers are the row's `routers` field, written through dsh's settings service into the Harness Profile's `cordis.patch.yml`, as the Plugins tab writes its fields (ADR 23, ADR 32). A custom API cannot take the ID `router`.

**Requests.** Each request goes to the first switched-on Route that can serve it:

* A Route rests (is passed over) while a block covers it or its provider's latest usage reading (ADR 18) shows a reached limit. A reached limit whose reset time has passed counts as recovered without waiting for the next reading.
* A Route is skipped for one request when the conversation is longer than its context window, when the request has images and the model takes none, or when dsh cannot serve it (no key, removed from the Models tab). The first switched-on Route's context window overflow goes to dsh instead, which compacts for it, since the Router reports that Route's context window and image support.
* A used-up quota or credit (`QUOTA`, `ACCOUNT_QUOTA`) moves on at once and rests the whole provider: until the reset of the usage reading taken right away for providers whose usage the harness reads (OpenCode Go, Command Code, Experiential Labs), else until the provider's Retry-After, else for 10 minutes. A rate limit from such a provider is checked the same way, as it may be the plan's limit.
* Temporary failures (`RATE_LIMIT`, `SERVER`, `TIMEOUT`, `TRANSPORT`, `EMPTY_RESPONSE`, and the like) first run the Route's own retry policy; when its retries are spent, the Route rests for a minute or until Retry-After, and the next takes over. The Router's own route has no retries, so dsh's retry does not repeat the whole walk.
* An authentication error and any other failure reach the agent unchanged. So does a failure after the Route started to answer, since its partial answer is already in the stream.
* When every Route rests, the request waits, with no limit, for the first to recover, and the session shows that it waits.

**Going back.** A Router chooses per Router whether a recovered Route above the serving one takes over at the next request (the default) or at the next turn.

**Sharing.** Each session sends the blocks it learns to the Provider Plugin, which keeps them in memory with the latest usage readings and sends both to every running session. Usage readings taken after a failure go to the Plugin's usage store like readings after responses. Saving Routers on the Model Router tab sends them to every running session, which uses them from its next request; a deleted Router fails the next request of an agent that uses it, and the tab's confirmation names how many agents use it.

**Reasoning levels.** The picker offers Router Default, the default, followed by the first Route's levels. A level the agent picks goes to each Route that takes it; Router Default, or a level a Route does not take, gives the Route the level set for it on the tab, which defaults to the model's own.

**Replay state.** The Router stores each answer with the Route that gave it, and hands that Route's replay state back only to the adapter that wrote it, so a Route's thinking state never reaches another adapter. The model is not told about switches.

**What the user sees.** The model picker lists the Routers first, as "Name (Router)". The timeline notes each switch, each return, and each wait; a pill above the composer shows the serving Route, and its popover each Route's state. The turn details show the Route that answered as the Model, and the Router. The tab shows each Route's state and usage. The `subagent` tool's description lists the Routers by ID and name; a subagent created without a model uses its parent's Router.

### Consequences

* Good, because a used-up quota mid-turn costs one failed attempt, not the turn.
* Good, because one agent's used-up quota moves every agent on at once, and a usage reading at its limit moves them on before any request fails.
* Good, because dsh's conversation, compaction, and token meter see one model throughout.
* Good, because authentication errors and broken answers still reach the user.
* Bad, because the Router reports only its first Route's context window and image support, so a long conversation can outgrow a later Route, which is then skipped.
* Bad, because a waiting request has no limit and holds the turn until a Route recovers or the user stops it.
* Bad, because blocks live only in the Plugin's memory: a restart forgets them, and each agent learns them again from one failure or the next usage reading.
* Bad, because a Route's thinking state is lost when the Router switches between adapters, which can cost cache hits.

### Confirmation

Unit tests cover the shared rules (failure kinds, block lengths and merging, usage readings at their limit, reasoning levels, validation), the Router's walk against a fake dsh (moving on after a used-up quota, retries before resting, passing on authentication errors and broken answers, waiting and going back, the next-turn timing, skipped Routes, reasoning levels, edits and deletion), replay state, and the Plugin's sharing of blocks and readings. An end-to-end test against dsh and two mock model servers saves a Router through the admin actions, checks the model picker, and checks that a used-up quota on the first Route hands the turn to the second, rests the first, reports the block to the host, notes the switch, and shows the Route in the turn details; and that a deleted Router fails the next request.

## Pros and Cons of the Options

### A `router` provider route in dsh whose adapter dispatches each request to a Route

* Good, because the switch happens inside the request dsh already made, with nothing to replay.
* Good, because dsh's model selection, the picker, and subagents carry one ID, `router/<id>`.
* Bad, because the adapter must reproduce per-Route retries and keep replay state per adapter itself.

### Reselect the agent's Route in the Bundle after a failure

* Good, because each Route is selected as itself, with its own context window.
* Bad, because dsh applies a new Route at the next step only, so the failed step still fails the turn.
* Bad, because every switch inserts dsh's model-change notice into the conversation and changes the model the picker shows.

### Change the Paseo agent's model from the Provider Plugin after a failure

* Good, because it needs nothing from dsh.
* Bad, because the turn has already failed when the Plugin learns of it, and the agent's model in Paseo changes under the user.

## More Information

This amends ADR 18: usage readings also decide whether a Route can serve, sessions read a provider's usage after a failure as well as after a response, and the Plugin sends its readings to the sessions. The design was agreed in an interview with the user, who chose the switching conditions, the per-Router return timing, the unlimited wait, sharing through the Plugin, and the picker's Router Default.
