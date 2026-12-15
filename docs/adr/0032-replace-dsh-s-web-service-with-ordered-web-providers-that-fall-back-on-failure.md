---
number: 32
title: Replace dsh's web service with ordered Web providers that fall back on failure
status: accepted
date: 2026-12-15
links:
- target: 23
  kind: amends
- target: 24
  kind: supersedes
---

# Replace dsh's web service with ordered Web providers that fall back on failure

## Context and Problem Statement

dsh's `web_search` and `web_fetch` tools (dsh-tool-web) call dsh's web service (dsh-web), which uses one Web provider per job: the one named in `web.searchProvider` or `web.fetchProvider`, or the one dsh's Automatic rule picks. Of the four Web providers dsh ships, only Direct fetch (`http`) works without a DeepSeek API key or a signed-in DeepSeek account (ADR 24), so agents get no `web_search` unless the user pays DeepSeek. dsh has no priority list and no fallback on purpose: its design note says a fallback hides gateway and credential misconfiguration.

The user wants agents to search and fetch without any key through several free Web providers, to use keyed ones as well, and to switch each on or off and order them on the settings screen. When one Web provider fails or runs out of its free allowance, the next should take over, as websearch-mcp (the user's Go MCP server) does for its keyless fetch vendors.

How should the Bundle put several Web providers behind dsh's tools?

## Decision Drivers

* Agents should search and fetch with no key and no account.
* The user decides which Web providers run and in what order.
* A Web provider that fails or runs out of allowance should not leave the agent without a result while another could serve it.
* dsh's tools, their prompt sections, output format, and readiness checks should keep working, and so should DeepSeek's Web providers for users who want them.
* A fallback must not hide what went wrong.

## Considered Options

* Replace dsh's web service with a subclass that walks ordered lists
* Register one Web provider that walks the lists, and pin dsh's choice to it
* Disable dsh-tool-web and ship Bundle-native `web_search` and `web_fetch` (ADR 4's pattern)

## Decision Outcome

Chosen option: "Replace dsh's web service with a subclass that walks ordered lists", as the user chose, because dsh's tools and every registered Web provider, DeepSeek's included, keep working unchanged, while selection, fallback, and readiness become the Bundle's.

* The Bundle patch disables dsh's `web` row and inserts a Bundle plugin that provides the `web` service with a subclass of dsh-web's `WebRuntime`. dsh-tool-web and the Web providers that inject `web` register into it as before, and the Bundle's own Web providers (ADR 33) register the same way.
* Its config holds a search order and a fetch order: lists of Web provider ids, each with an on/off switch. The two are separate because some Web providers only fetch, and some suit one job better than the other. A registered Web provider missing from a list is appended to it, switched off.
* `search` and `fetch` try the switched-on Web providers in order, skipping any that cannot authenticate on the step's route (`ready`) or are cooling down. They move to the next one on any error (timeouts, network errors, rate limits, 401, 402, 403, 5xx, unsupported content, bot blocks) and, as the user chose, on an empty result: a search with no sources, or a fetch with no text. An abort stops at once. When every Web provider fails, the error lists each one with its reason; when all of them return nothing, the empty result says which were tried.
* A result names the Web provider that served it and any it skipped, with the reason, in the text the model reads, so a wrong key shows up instead of hiding behind the fallback.
* A Web provider that reports a rate limit, an exhausted allowance, or no credit cools down until its `Retry-After` or reset time, or for 10 minutes when it gives neither. A refusal that concerns one site, such as Keenable's sites that need a key, moves on without a cooldown. The memory is per list entry and lasts as long as the dsh process, that is, one agent; a new agent learns it again with one request.
* Timeouts default to 15 seconds per Web provider and 60 seconds in all for search, and 30 and 120 seconds for fetch. All four can be changed on the Plugins tab. The Bundle patch sets dsh-tool-web's own timeouts, which are not volatile, above the highest values the tab allows, so the service's limits are the ones that apply.
* `searchReady` and `fetchReady` are true when any switched-on Web provider is ready on the route, so dsh offers the tools whenever one can serve. Changes to the lists, the timeouts, and the keys reach agents started after the change, as other plugin settings do (ADR 23).
* The Plugins tab's Web search and fetch dialog (ADR 23) shows the two lists with a switch and up and down buttons on each row, the four timeouts, and the API keys (ADR 33). A Web provider that needs a key it lacks is labelled and skipped. The row warns only when no switched-on Web provider in a list is ready. This replaces ADR 24's per-provider labels, its warnings, and its copy of dsh's Automatic rule. The `web` choice fields leave the tab; DeepSeek Search API's result count stays.
* The earlier `searchProvider` and `fetchProvider` choices are not carried over, as the user chose; every profile starts from the default lists (ADR 33). The release notes and README say so.

### Consequences

* Good, because agents keep dsh's tools, prompts, and output, and any Web provider that dsh or another dsh plugin registers can join the lists.
* Good, because a failing or exhausted Web provider no longer leaves the agent without a result, and the result says what was skipped and why.
* Bad, because the Bundle subclasses an internal dsh class, which must be checked on every dsh upgrade (the Bundle already pins `engines.dsh` below 0.3.1).
* Bad, because the settings namespace moves from `web` to the Bundle plugin's entry, `paseo-harness-web`, and users' earlier choices are dropped.
* Bad, because one call can send a query or URL to more than one third party, and an empty result can spend several free allowances.
* Bad, because the tools keep dsh's parameters (`queries`, `url`), so the model cannot ask for more results, a later part of a long document, or a particular Web provider.
* Bad, because cooldowns are not shared between agents, so each new agent may hit a limited Web provider once.

### Confirmation

Unit tests cover the walk through a list (skips, each fallback trigger, abort, all failed, all empty), cooldowns from `Retry-After`, reset times, and the default, the timeouts, readiness, and the dialog's warnings and row states. End-to-end tests against dsh check that `web_fetch` reaches the new service and names the Web provider that served, that a failure names every Web provider skipped and why, and that the Plugins tab reads and writes the lists, the timeouts, and the keys. In Paseo, an agent with no keys searches and fetches.

## Pros and Cons of the Options

### Replace dsh's web service with a subclass that walks ordered lists

* Good, because DeepSeek's Web providers and dsh's readiness checks take part without reading private fields.
* Good, because dsh's tools stay as they are.
* Bad, because it depends on `WebRuntime`'s internals.

### Register one Web provider that walks the lists, and pin dsh's choice to it

* Good, because it uses only dsh's public registration.
* Bad, because DeepSeek's Web providers can join the lists only through the registry's private maps, the risk ADR 24 took for its labels.
* Bad, because the registry then lists the walker next to the Web providers it walks.

### Disable dsh-tool-web and ship Bundle-native tools

* Good, because parameters, descriptions, and output are ours to design.
* Bad, because it is the most code: the prompt sections, output format, caps, and readiness hiding must be rebuilt.
* Bad, because DeepSeek's Web providers would still be reachable only through private fields.

## More Information

Facts come from dsh 0.3.0-rc.2: the registry and selection in `packages/web/web/src/index.ts`, the tools in `packages/web/tool-web/src`, and the design note `.agents/notes/archived/architecture/2026-10-29-web-provider-selection.md`. websearch-mcp rotates its keyless fetch vendors and moves on only when one reports a rate limit. ADR 33 decides the Web providers and the default lists, and ADR 34 decides how internal URLs are fetched. When accepted, this ADR amends ADR 23 and supersedes ADR 24.
