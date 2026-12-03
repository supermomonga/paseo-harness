---
number: 2
title: Speak the Paseo provider protocol directly from the Bundle
status: accepted
date: 2026-11-29
links:
- target: 28
  kind: amendedby
---

# Speak the Paseo provider protocol directly from the Bundle

## Context and Problem Statement

This project ships two pieces: a dsh Bundle that turns DeepSeek Harness into a Paseo-dedicated harness (booted as `dsh --profile paseo-harness`), and a Paseo Provider Plugin that registers the `paseo-harness` Provider. They need a channel between Paseo and the running dsh process.

dsh already ships an ACP app, and Paseo can run ACP agents, but that path cannot carry the integration this project exists for:

* Paseo's SDK ACP adapter only advertises `prompt.message`, `prompt.command`, `session.configure`, and `permission` (plus image, list, and persistence when the agent declares them). It explicitly fails archive, unarchive, and revert. Subsessions, metrics, rewind, `can_stop_runtime`, output schemas, tool policy, and plugin timeline items are unavailable over ACP.
* dsh's ACP app (0.2.2-rc.1) sends messages only after they complete (no token streaming), always reports tool calls with kind `other` and no diffs or locations, offers only `allow_once` / `reject_once` permissions, and has no modes, plans, slash commands, or `session/load`. A prompt does not finish until every subagent under it finishes.
* An existing third-party plugin that wraps `dsh --profile acp` over ACP documents the same gaps: no slash commands, steering, or plans, and Paseo's additional system prompt never reaches dsh.

Where should the translation between dsh and Paseo's provider protocol (`ProviderInput` / `ProviderEvent`) live, and over which transport?

## Decision Drivers

* Reach every capability of Paseo's provider protocol: subsessions, metrics, revert, output schemas, tool policy, plugin timeline items, steering, token streaming, and accurate tool call details.
* Mapping with full fidelity needs dsh's internal events (`llm/stream`, `tools/*`, `approval/request`, `session/event`), not a summary of them.
* One component should own the protocol mapping.
* The Bundle is only meant to run under Paseo.

## Considered Options

* A dedicated surface in the Bundle that speaks Paseo's provider protocol over stdio
* dsh's sdk app (JSON-RPC over stdio), translated inside the Provider Plugin
* ACP, extended with `_meta` fields and custom methods

## Decision Outcome

Chosen option: "A dedicated surface in the Bundle that speaks Paseo's provider protocol over stdio", because it is the only option that reaches dsh's internal events directly while keeping the mapping in a single place.

The Provider Plugin launches `dsh --profile paseo-harness` from `connect()` and relays `ProviderInput` and `ProviderEvent` messages over stdio. The Bundle's surface maps those messages onto dsh.

The Provider Plugin is the only supported entry point. When the profile is launched without the Provider Plugin's context (for example, by hand in a terminal), it stops at startup with a clear error instead of running in a degraded mode.

### Consequences

* Good, because every capability of Paseo's provider protocol becomes reachable, and the mapping reads dsh's internal events directly.
* Good, because the Provider Plugin stays a thin launcher and relay.
* Good, because no tool needs a code path for running outside Paseo.
* Bad, because the Bundle is coupled to Paseo's pre-1.0 provider protocol, so a protocol change requires a Bundle release, and the Bundle and the Provider Plugin must be released in matching versions.
* Bad, because the project owns a new dsh surface instead of reusing the ACP app, and absorbs changes to dsh's pre-1.0 plugin API.
* Bad, because the profile cannot be used on its own in a terminal.

### Confirmation

During implementation, verify that a session launched through the Provider Plugin produces streamed messages, typed tool call details, and subsessions in Paseo, and that launching `dsh --profile paseo-harness` without the Provider Plugin exits with the startup error.

## Pros and Cons of the Options

### A dedicated surface in the Bundle that speaks Paseo's provider protocol over stdio

* Good, because the surface sees dsh's internal events and can emit any `ProviderEvent`.
* Good, because the protocol mapping lives in one component.
* Bad, because the project writes and maintains a dsh surface.

### dsh's sdk app (JSON-RPC over stdio), translated inside the Provider Plugin

* Good, because the Bundle needs little code on the dsh side.
* Bad, because the Provider Plugin can only forward what the sdk protocol exposes.
* Bad, because the knowledge of dsh is split between the Bundle and the Provider Plugin.

### ACP, extended with `_meta` fields and custom methods

* Good, because the Provider Plugin could start from Paseo's existing ACP adapter.
* Bad, because the ACP adapter does not handle subsessions, revert, or archive, so most of the adapter would be rewritten anyway.
* Bad, because the extensions would be private to this project and still pass through dsh's ACP app and its limits.

## More Information

The facts above come from dsh 0.2.2-rc.1 (source tag `dsh-v0.2.2-rc.1`) and the locally installed Paseo 0.17.3. The project targets Paseo 0.18 and later. Revisit this decision if Paseo's ACP path gains these capabilities, or if dsh's ACP app gains streaming, typed tool calls, and subsessions.

Related: ADR 3 decides how Paseo features reach dsh as tools.
