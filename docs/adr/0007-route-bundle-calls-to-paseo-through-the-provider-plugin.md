---
number: 7
title: Route Bundle calls to Paseo through the Provider Plugin
status: accepted
date: 2026-11-29
links:
- target: 64
  kind: amendedby
---

# Route Bundle calls to Paseo through the Provider Plugin

## Context and Problem Statement

Replacement tools in the Bundle (ADR 4, ADR 6) must create Paseo child agents, wait for them to finish, send them prompts, list them, interrupt them, and archive them. Three paths reach Paseo from the dsh process. The facts below come from Paseo 0.18.1, which does not differ from the local 0.17.3 here.

* **The forwarded `paseo` MCP server.** It is already available in every session. However, it has no tool that waits for a child to finish, so the Bundle would have to poll `get_agent_status`. `create_agent` cannot set a working directory, and `list_agents` cannot filter by parent.
* **The daemon, through `@getpaseo/client`.** The full API is available. However, a daemon with a password requires credentials that Paseo does not hand to agents, the parent is only self-declared, and Paseo documents only its CLI for use from agents.
* **The Provider Plugin, over the stdio channel from ADR 2.** The Provider Plugin runs inside Paseo's plugin host and can use the plugin API: `paseo.agents.create` with an explicit `parent`, `cwd`, Provider, and model, `waitForFinish`, `subscribe`, `send`, `archive`, and listing children by the `paseo.parent-agent-id` label. Children created this way get no Paseo completion prompt, so the Bundle can deliver its own. The plugin API has no cancel, and `connect()` does not receive the API object. A provider can only keep the object it receives in a hook context, which Paseo does not document.

Which path should the Bundle use to call Paseo?

## Decision Drivers

* Detect child completion without polling.
* Need no credentials beyond what Paseo already gives the Provider.
* Record parent and child relationships explicitly.
* Keep knowledge of Paseo's APIs out of the Bundle where possible.

## Considered Options

* Requests over the stdio channel, served by the Provider Plugin with Paseo's plugin API
* The forwarded `paseo` MCP server, called by the Bundle
* A direct daemon connection from the Bundle through `@getpaseo/client`

## Decision Outcome

Chosen option: "Requests over the stdio channel, served by the Provider Plugin with Paseo's plugin API", because it detects completion without polling, needs no extra credentials, and records the parent explicitly.

* The shared protocol package adds requests from the Bundle to the Provider Plugin, alongside the provider protocol messages from ADR 2.
* The Provider Plugin serves them with Paseo's plugin API, finding the calling agent through `PASEO_AGENT_ID` in the session's environment.
* For interrupts, which the plugin API lacks, the Provider Plugin calls `cancel_agent` on the `paseo` MCP server whose address and token it receives when the session opens.

### Consequences

* Good, because completion arrives as an event, and the Bundle can turn it into dsh's own completion notice.
* Good, because the Bundle needs no Paseo credentials and does not depend on Paseo's client libraries.
* Bad, because keeping the plugin API object from a hook context is undocumented and may break in a Paseo release.
* Bad, because interrupts take a second path through MCP.
* Bad, because every new Paseo-backed tool needs a new request in the shared protocol.

### Confirmation

During implementation, verify that a child created through the Provider Plugin carries the calling agent as its parent, that its completion reaches the Bundle without polling, and that `interrupt_agent` stops a running child.

## Pros and Cons of the Options

### Requests over the stdio channel, served by the Provider Plugin with Paseo's plugin API

* Good, because it reuses the existing channel and Paseo's own process.
* Bad, because it relies on an undocumented way to obtain the plugin API object.

### The forwarded `paseo` MCP server, called by the Bundle

* Good, because nothing new is needed.
* Bad, because the Bundle must poll for completion, cannot set the child's working directory, and cannot list children by parent.

### A direct daemon connection from the Bundle through `@getpaseo/client`

* Good, because the whole client API is available.
* Bad, because it needs credentials on password-protected daemons, and Paseo does not document it for use from agents.

## More Information

Related: ADR 2 defines the stdio channel, and ADR 6 defines the tools that use these requests.
