---
number: 36
title: Let a Model Router hide its Routes from the model picker
status: accepted
date: 2026-12-16
links:
- target: 35
  kind: amends
---

# Let a Model Router hide its Routes from the model picker

## Context and Problem Statement

ADR 35 lists each Model Router in Paseo's model picker beside the Routes it uses, which stay listed as models of their own. A user who builds a "DeepSeek V4.1 Flash Router" from DeepSeek V4.1 Flash on OpenCode Go and on Command Code then sees three DeepSeek V4.1 Flash entries, and wants only the Router.

The user first asked for a switch in the Router editor that also offers the models a provider has not enabled, so the provider's own entry could be turned off on the Models tab. That works for Command Code and Experiential Labs, whose chosen models narrow only the listing (ADR 20, ADR 27). It does not work for a `llm-pi-ai` route such as OpenCode Go: its `models` list is what dsh serves, and a model removed from it, with its context window and input types, can no longer be called by anyone, a Router included. dsh has no setting that serves a model without listing it.

How should the user keep a Router's Routes out of the model picker?

## Decision Drivers

* Every provider kind should work, OpenCode Go included.
* dsh's settings for a provider should keep meaning what dsh says they mean.
* A Route hidden from the picker must still serve its Routers and the agents already using it.
* The change should be small and stay on the Model Router tab.

## Considered Options

* A per-Router option that hides its Routes from the picker
* A per-model "show in the model picker" switch on the Models tab
* A Router editor switch that offers the models a provider has not enabled

## Decision Outcome

Chosen option: "A per-Router option that hides its Routes from the picker", because it is the only option that covers every provider without changing what dsh serves, and the user chose it.

* A Router gains `hideRoutes`, set by a checkbox in the Router editor, "Hide this Router's Routes from the model picker", and stored with the Router only when on. The Router list notes it.
* The Bundle leaves every Route of such a Router, switched on or off, out of the catalog it gives Paseo, and out of the models a session reports. A session keeps its own model in its list even when hidden.
* Nothing else changes: dsh still serves the Routes, the Router editor still offers them, other Routers may use them, and the agents that use them keep working, as a model left out of Command Code's listing does (ADR 20).
* When dsh's default model is hidden, Paseo's default becomes the first Router that hides it, which stands in for it, rather than an unrelated model.
* Paseo lists the models again after the tab saves (ADR 35), so the picker follows at once.

### Consequences

* Good, because the picker shows the Router alone, for Routes on any provider.
* Good, because the Models tab and dsh's settings are untouched, so hiding never costs a model its definition.
* Bad, because a Route cannot be listed on its own while a hiding Router holds it; the user must switch the option off, or remove the Route, to pick it directly.
* Bad, because a session opened before a change keeps the list it reported until it reports again.

### Confirmation

Unit tests cover which Routes the Routers hide, the default model when dsh's default is hidden, and that a saved Router names `hideRoutes` only when on. The end-to-end test of ADR 35 saves the Router with the option on and checks that the catalog lists the Router but neither Route, that the tab still offers the Routes, that the session's model list leaves them out, and that the Router still serves through them.

## Pros and Cons of the Options

### A per-Router option that hides its Routes from the picker

* Good, because it works for every provider and keeps dsh's settings as they are.
* Good, because the choice sits where the Router is made.
* Bad, because hiding follows Router membership: a model cannot be both in a hiding Router and listed on its own.

### A per-model "show in the model picker" switch on the Models tab

* Good, because each model is shown or hidden on its own, Router or not.
* Bad, because the Bundle must keep a second list beside dsh's, and Command Code's chosen models would then have two controls with overlapping meaning.
* Bad, because it changes the Models tab, which follows dsh Web's Models page (ADR 17).

### A Router editor switch that offers the models a provider has not enabled

* Good, because it is what the user first asked for, and is enough for Command Code and Experiential Labs.
* Bad, because OpenCode Go and other `llm-pi-ai` routes serve only their listed models, so a model the user removed there could not be used by the Router.

## More Information

This amends ADR 35, whose picker listed every Route. The user chose the option from the three above after hearing that `llm-pi-ai` routes serve only their listed models.
