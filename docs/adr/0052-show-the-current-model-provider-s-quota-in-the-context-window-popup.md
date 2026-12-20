---
number: 52
title: Show the current model provider's quota in the context-window popup
status: accepted
date: 2026-12-20
links:
- target: 18
  kind: amends
- target: 35
  kind: amends
---

# Show the current model provider's quota in the context-window popup

## Context and Problem Statement

Paseo's context-window popup has a plan-usage section backed by the agent's account usage
reports. A paseo-harness agent showed "Loading usage..." and then no cards, even though the
Provider Plugin already registers quota sources for Paseo's Usage view (ADR 18). Paseo 0.22.0
only asks for an agent's usage when the provider exposes a resolved session launch through its
provider registration; the Provider Plugin declared no `command`, so the daemon's usage session
was null and every agent-scoped query returned no reports. The popup also needs the single quota
source for the model the agent is actually using, including the active Route when the selected
model is a Model Router (ADR 35), and it must follow model changes made in the picker.

## Decision Drivers

* Show the quota of the provider the agent's current model uses in Paseo's context-window popup.
* For a Model Router, show the quota of the Route that serves the session, or the first Route
  that can serve next, and follow Route changes.
* When the model picker changes the model's provider, show the new provider's quota on the next
  lookup instead of another provider's card.
* Keep the host-wide Usage view listing every configured account.
* Keep the Managed Runtime and Harness Home owned by the Provider Plugin (ADR 10).

## Considered Options

* Declare a provider command for Paseo's usage session and report each session's active model
  provider to the Provider Plugin, so ordinary usage sources filter by session model.
* Report quota as session metrics so it appears in the context popup without usage sources.
* Show every configured quota source in the agent popup, independent of the selected model.
* Wait for Paseo to expose a plugin-provider usage session without a provider command.

## Decision Outcome

Chosen option: "Declare a provider command for Paseo's usage session and report each session's
active model provider to the Provider Plugin", because it uses Paseo's existing account-usage
cards and keeps each provider's discovery and fetch logic in its own usage source.

* The Provider Plugin declares the resolved Managed Runtime's Node.js and dsh entry as its
  `ProviderRegistration.command` (with `--profile paseo-harness`), or uses the running Node.js
  before the runtime is installed so Paseo still asks `status()` for setup. The plugin still
  launches dsh itself; Paseo uses the resolved launch only for provider diagnostics, installation
  checks, and the session's usage scope.
* Each Bundle session sends `usage.target` with the provider of its current model: the model
  route's provider for a direct model, or the active Route's provider for a Model Router. The
  active Route is the last serving Route that can still serve, else the first enabled Route that
  can serve next. The target is sent before `session.config`, and again whenever a Router event
  changes the active Route.
* The Provider Plugin keeps the target per Paseo agent and running session. A quota source's
  `discover(scope)` answers only when the session's model provider matches its provider;
  global and configured-provider lookups still return every account, so the host-wide Usage view
  is unchanged. The existing DeepSeek balance and Sakura plan sources follow the same filter.
* Paseo keys agent usage by the session's model, so changing the model in the picker fetches the
  new model's reports; the target reported before the configuration event makes the new provider
  win that lookup even for two model IDs that share a Router.

### Consequences

* Good, because the context-window popup shows the same quota cards as Paseo's Usage view for
  paseo-harness agents.
* Good, because Router agents show the active Route's provider, including while the Router moves
  between providers.
* Good, because changing the model picker to another provider switches the quota source without
  polling unrelated providers.
* Bad, because the provider now declares a command Paseo resolves, so provider diagnostics show
  its executable even though the plugin starts dsh itself.
* Bad, because a quota source does not run for a provider with no usage source; such a model
  shows the loading line and then no cards, as before.
* Bad, because a failover that keeps the same model ID does not invalidate an already-open
  popup's query key; reopening the popup shows the new active provider's quota.

### Confirmation

Provider unit tests cover `usage.target` forwarding and forgetting, provider command resolution,
session-scope matching for direct models and Router targets, model-provider switching, and the
quota sources' host-wide versus session discovery. Bundle unit and end-to-end tests cover the
active Route, initial target, Router failover changing the target, and model configuration
switching between providers. The Repository's `bun run check` runs the build, embed checks,
typechecks, unit tests, and the real-dsh end-to-end suite.

## Pros and Cons of the Options

### Declare a provider command and report the active model provider

* Good, because Paseo's existing agent usage flow, cache, and usage cards work without a Paseo
  change.
* Good, because host-wide and agent-scoped lookups share the same usage sources.
* Good, because the target updates before model configuration reaches Paseo.
* Bad, because the plugin must declare a command it does not itself spawn through.
* Bad, because the target is additional Bundle-to-plugin state for Router sessions.

### Report quota as session metrics

* Good, because session metrics already appear in the context-window popup.
* Bad, because metrics are text rows, not quota cards with meters, reset times, and balances.
* Bad, because it duplicates each provider's quota presentation and misses the Usage view.

### Show every configured quota source for every agent

* Good, because no session target needs to be tracked.
* Bad, because unrelated providers' cards appear in the popup.
* Bad, because opening the popup discovers and may fetch every configured provider.

### Wait for Paseo to expose a plugin-provider usage session without a command

* Good, because the Provider Plugin would keep no command in its registration.
* Bad, because the popup stays empty on current Paseo releases.

## More Information

Paseo 0.22.0 builds the session's usage scope from a resolved `ProviderRegistration.command`,
and the plugin's agent usage query is keyed by the session's model. The change keeps the
Provider Plugin's runtime ownership from ADR 10 and extends the usage-source and Router behavior
decided in ADR 18 and ADR 35.
