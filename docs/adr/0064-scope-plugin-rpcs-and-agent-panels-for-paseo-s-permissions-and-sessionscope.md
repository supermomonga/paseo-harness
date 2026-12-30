---
number: 64
title: Scope plugin RPCs and agent panels for Paseo's permissions and SessionScope
status: accepted
date: 2026-12-30
links:
- target: 7
  kind: amends
- target: 15
  kind: amends
---

# Scope plugin RPCs and agent panels for Paseo's permissions and SessionScope

## Context and Problem Statement

Paseo 0.23.0 introduces protected hosts with daemon permissions and SessionScope. A plugin RPC or
subscription without an explicit `permissions` declaration now requires `daemon.manage`, which only
an owner has, so collaborators would lose every paseo-harness panel, pill, and settings screen.
`context.paseo` in RPC and subscription handlers is also caller-scoped and disposed when the handler
returns, and the daemon enforces SessionScope on the agents a caller may reach.

paseo-harness declared no permissions, subscribed to every agent's UI state in one stream, and
forwarded agentId RPCs straight to its session directory. `models.apply` and `router.apply` started
`providers.refresh` without awaiting it on the handler's API, and the Provider Plugin kept Paseo's
API only from hook contexts. Which 0.23.0 additions should the plugin adopt, and how should it stay
compatible with Paseo 0.22.x?

## Decision Drivers

* Let a protected host's collaborator use the Goal, Jobs, Trajectory, and Memory panels and pills
  with `workspace.read` / `workspace.write`.
* Keep host-wide settings changes owner-only with `daemon.manage`.
* Never expose an out-of-scope agent's state, trajectory, jobs, goal, or memory to a scoped caller.
* Let provider-list refreshes outlive an RPC handler without relying on a disposed caller-scoped API.
* Keep `requirements.paseo` at `>=0.22.0` by feature-detecting 0.23-only server APIs.
* Do not adopt provider instances, shared authentication sources, `server.dataDir`, `server.host`,
  async startup, or the new client rendering and navigation APIs in this change.

## Considered Options

* Declare explicit permissions, scope per-agent UI to the caller, and use `server.paseo` when present
* Raise `requirements.paseo` to `>=0.23.0` and use the new APIs directly
* Keep the implicit `daemon.manage` default and leave the panels owner-only

## Decision Outcome

Chosen option: "Declare explicit permissions, scope per-agent UI to the caller, and use
`server.paseo` when present", because it restores collaborator access on 0.23.0 protected hosts
while keeping Paseo 0.22.x working.

* `@getpaseo/client`, `@getpaseo/plugin`, and `@getpaseo/protocol` move to `0.23.0` in the Provider
  and Bundle development dependencies. Every shared RPC and subscription declares its permission:
  per-agent reads (`agents.state`, `jobs.output`, `trajectory.*`, `memory.view`, `memory.read`) use
  `workspace.read`; per-agent writes (`goal.action`, `jobs.kill`, `memory.save`, `memory.delete`,
  `memory.settings`) use `workspace.write`; host settings reads use `daemon.read`; host settings
  changes use `daemon.manage`. Paseo 0.22.x ignores the field and keeps its previous behavior.
* `agents.state` takes `{ agentId }` and pushes only that agent's `{ state }` (or null). The client's
  `useAgentUiState`, Goal panel, and Jobs panel subscribe for their own agent instead of filtering
  one all-agent stream.
* Every agentId RPC refreshes the agent through the caller-scoped
  `context.paseo.agents.ref(agentId).refresh()` before forwarding to the session. Memory already
  used this check and now shares the helper. A caller outside SessionScope is rejected with the
  same "not available" error; 0.22.x's unscoped API keeps working as before.
* `models.apply` and `router.apply` refresh Paseo's provider list with `server.paseo` when Paseo
  provides it, falling back to the handler's `paseo` on 0.22.x. `PaseoApiHolder` is seeded from
  `server.paseo` at startup and still remembers hook APIs on older releases.
* `requirements.paseo`, README, and OVERVIEW keep the 0.22.0 minimum.

### Consequences

* Good, because collaborators on 0.23.0 protected hosts can use the agent panels and pills while
  host-wide settings remain owner-only.
* Good, because a scoped caller cannot read or change another scope's agent state, trajectory, jobs,
  goal, or memory through the plugin.
* Good, because provider-list refreshes run on the plugin's service account and survive the
  caller-scoped handler lifetime.
* Good, because Paseo 0.22.x remains supported through feature detection.
* Bad, because every agentId RPC adds a caller-scoped agent refresh round-trip before the session
  query.
* Bad, because the permission map is maintained by hand and must be extended with every new RPC.

### Confirmation

Unit tests check the permission declared by every shared RPC and subscription, that agentId RPCs
and the state subscription refuse agents the caller cannot refresh, that the subscription pushes
only its agent's state and releases on abort, and that memory's shared access check still enforces
its provider and child-agent rules. `bun run check` builds the Bundle, checks embedded files,
typechecks both packages against 0.23.0, and runs the unit and end-to-end tests. Manual checks on
Paseo 0.23.0 protected hosts cover owner and collaborator access, out-of-scope agents, provider
refresh after saving Models or a Router, and behavior on Paseo 0.22.4.

## Pros and Cons of the Options

### Declare explicit permissions and scope per-agent UI to the caller

* Good, because it meets the protected-host access model without dropping older Paseo releases.
* Good, because the daemon still enforces both permissions and SessionScope; the plugin adds only
  the scope check the daemon cannot see through the provider channel.
* Bad, because it carries permission declarations and compatibility fallbacks for older hosts.

### Raise `requirements.paseo` to `>=0.23.0` and use the new APIs directly

* Good, because it removes the 0.22.x fallbacks and hook-only API path.
* Bad, because users on 0.22.x would lose the plugin even though its provider protocol is unchanged.

### Keep the implicit `daemon.manage` default

* Good, because no code changes are needed.
* Bad, because collaborators cannot use any paseo-harness panel or pill on protected hosts.

## More Information

The Paseo changes are plugin RPC permissions and caller-scoped handler APIs (#14203, #15241) and
SessionScope enforcement (#14224, #14231). `server.paseo` is Paseo 0.23's plugin service-account
client; `context.paseo` in RPC and subscription handlers acts as the caller and is disposed when the
handler or subscription ends. Related: ADR 7 (Paseo API access through the Provider Plugin) and
ADR 15 (goal, jobs, and trajectory views).
