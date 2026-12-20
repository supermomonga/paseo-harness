---
number: 18
title: Read subscription usage inside dsh, polled and refreshed after responses
status: accepted
date: 2026-11-30
links:
- target: 17
  kind: amends
- target: 19
  kind: amendedby
- target: 35
  kind: amendedby
- target: 41
  kind: amendedby
- target: 52
  kind: amendedby
---

# Read subscription usage inside dsh, polled and refreshed after responses

## Context and Problem Statement

Subscription plans such as OpenCode Go limit usage per rolling 5 hours, per week, and per month. Users want to see how much of each limit is used, on Paseo's usage display and in the plugin's Models tab, without leaving the agent.

dsh 0.2.2-rc.5 has no interface for this: its provider interface classifies quota errors (`QUOTA`, `ACCOUNT_QUOTA`) but cannot ask for remaining usage, and pi-ai 1.7.0 only signs in to subscription services. pi-ai offers an `onResponse` hook for response headers, but dsh's pi-ai adapter does not use it, and OpenCode Go's responses carry no usage or rate-limit headers (checked against the live API). OpenCode Go documents `GET https://opencode.ai/inference/go/v1/usage`, which answers each limit's percent used, status, and reset time for the bearer key; responses also report a request's dollar cost in `usage.opencode.allowance`, which dsh does not keep.

Keys stay in dsh's credential store (ADR 10). Paseo's usage display pulls reports from a plugin's usage source when it chooses.

How should paseo-harness keep subscription usage current?

## Decision Drivers

* Keys never leave dsh.
* Readings must be current while a session uses the provider, without polling at that rate when nothing runs.
* Each provider publishes usage differently, so the mechanism must take providers one at a time.

## Considered Options

* Read each provider's usage endpoint inside dsh: polled by the plugin server, and read by a session after each response from the provider
* Read rate-limit response headers through pi-ai's `onResponse`
* Estimate usage from each response's reported cost
* Poll only

## Decision Outcome

Chosen option: "Read each provider's usage endpoint inside dsh: polled by the plugin server, and read by a session after each response from the provider", because it gives the provider's own figures, works for OpenCode Go, which has no usage headers, and keeps the key in dsh.

* The Bundle reads a provider's usage with the key its profile names (`apiKeyEnv`, else the provider's fallback such as `OPENCODE_API_KEY`), resolved through dsh's credential store. Only OpenCode Go is supported so far.
* A session reads it 3 seconds after a response from a supported provider (the provider counts a request only after it ends), at most once every 30 seconds, and sends the reading to the Provider Plugin.
* The Provider Plugin keeps the newest reading per provider. Every minute it polls, through a short-lived `admin` process, each provider whose interval has passed since its last reading, from a poll or a session. The interval is a plugin setting per provider (default 10 minutes for OpenCode Go), edited in the provider's dialog on the Models tab.
* Each supported provider is a usage source on Paseo's usage display. The Models tab shows each supported provider's usage beside its key state, and its edit dialog shows each limit, its reset time, when it was read, a refresh button, and the polling interval.

### Consequences

* Good, because readings are the provider's own, and keys stay in dsh.
* Good, because a running session keeps the reading current, and the poller then waits a full interval after it.
* Bad, because each provider needs its own reader, and an undocumented endpoint can change without notice.
* Bad, because each poll starts a dsh process for about a second.

### Confirmation

Unit tests cover parsing OpenCode Go's answer, the poll schedule, keeping the newer reading, and the mapping to Paseo's usage report. Against the live API, `paseo usage` listed the OpenCode Go source with its three limits, and a session's response refreshed the reading 3 seconds after the turn ended.

## Pros and Cons of the Options

### Read usage endpoints inside dsh, polled and refreshed after responses

* Good, because it is exact and keeps keys in dsh.
* Bad, because it needs a reader per provider.

### Read rate-limit response headers through `onResponse`

* Good, because it costs no extra requests.
* Bad, because OpenCode Go sends no such headers, and dsh's adapter would need a patch to install the hook.

### Estimate usage from each response's reported cost

* Good, because it needs no extra requests.
* Bad, because it is an estimate that needs each model's monthly limit, and dsh does not keep the cost field.

### Poll only

* Good, because it is simplest.
* Bad, because readings are stale while a session uses the plan.

## More Information

OpenCode Go's usage endpoint is documented at https://opencode.ai/docs/go and its per-response cost at https://opencode.ai/docs/console/api/inference.
