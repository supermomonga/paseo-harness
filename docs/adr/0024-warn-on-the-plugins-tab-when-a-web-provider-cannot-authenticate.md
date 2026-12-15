---
number: 24
title: Warn on the Plugins tab when a web provider cannot authenticate
status: superseded
date: 2026-12-01
links:
- target: 23
  kind: amends
- target: 32
  kind: supersededby
---

# Warn on the Plugins tab when a web provider cannot authenticate

## Context and Problem Statement

Three of the four web providers dsh ships (DeepSeek server-side search, DeepSeek Search API, DeepSeek Fetch API) need a DeepSeek API key or a signed-in DeepSeek account. Before each model step, dsh asks the selected provider whether it can authenticate for the step's route, and leaves `web_search` or `web_fetch` out of the step when it cannot. The agent then has no tool rather than an error. Automatic search picks DeepSeek Search API on every route other than DeepSeek's own, so without a key no agent on another model can search; choosing DeepSeek Fetch API without a key also removes `web_fetch`, which Direct fetch would provide for free. An agent on a Command Code model confirmed this: it listed `web_fetch` and no `web_search`.

ADR 23's Web search and fetch dialog offered these providers without saying any of this. How should the tab show it?

## Decision Drivers

* The tab should say when its settings leave agents without a web tool, and what fixes it.
* The answer should be dsh's own, not a copy of its rules.

## Considered Options

* Ask dsh's web registry, and warn on the row and in the dialog
* Check only whether the DeepSeek API key is set, as dsh Web's page does
* Leave it to the agent's error messages

## Decision Outcome

Chosen option: "Ask dsh's web registry, and warn on the row and in the dialog", because the registry gives the same answer dsh uses to offer the tools, including a signed-in account.

* `plugins.settings` reports, for the saved choices, whether dsh offers `web_search` and `web_fetch` in conversations on DeepSeek models and on others (`searchReady` and `fetchReady`), and for each registered provider whether it is usable and can authenticate on each kind of route.
* The Web search and fetch row shows a warning when agents get no `web_search` or `web_fetch`, naming the remedy: add the official DeepSeek provider with its key on the Models tab, or, for fetch, choose Direct fetch.
* In the dialog, a provider that can serve no conversation now is labelled "(needs a key)", and the current choice shows the same warning before saving. Automatic search is judged by dsh's rule: server-side search on DeepSeek models, DeepSeek Search API elsewhere.
* Each provider's own answer is read from the registry's maps, which dsh does not document; if they are missing, the dialog shows no per-provider labels, and the saved choices' warning still comes from dsh's documented readiness checks.

### Consequences

* Good, because the tab says when agents cannot search or fetch, and why.
* Good, because the answer follows dsh's own checks, including a signed-in account.
* Bad, because per-provider answers rely on registry fields dsh does not document.
* Bad, because a key that is set but wrong still counts as ready, as in dsh; the agent then gets an error when it searches.

### Confirmation

Unit tests cover the warnings and how a choice in the dialog is judged. The end-to-end test, whose dsh has a DeepSeek key, finds every provider ready. In Paseo without a DeepSeek key, the tab warned that agents get no `web_search`, labelled the DeepSeek providers "(needs a key)", and warned before saving DeepSeek Fetch API.

## Pros and Cons of the Options

### Ask dsh's web registry, and warn on the row and in the dialog

* Good, because it matches what dsh offers the agent.
* Bad, because per-provider answers read undocumented fields.

### Check only whether the DeepSeek API key is set

* Good, because it uses only the credential store.
* Bad, because it misses a signed-in account and the route rules.

### Leave it to the agent's error messages

* Good, because it needs no work.
* Bad, because dsh withholds the tool instead of failing, so the agent never sees an error to report.
