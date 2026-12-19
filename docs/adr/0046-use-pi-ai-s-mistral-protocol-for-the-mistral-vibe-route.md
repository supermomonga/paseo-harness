---
number: 46
title: Use pi-ai's Mistral protocol for the Mistral Vibe route
status: accepted
date: 2026-12-19
links:
- target: 41
  kind: amends
---

# Use pi-ai's Mistral protocol for the Mistral Vibe route

## Context and Problem Statement

The `mistral-vibe` Route (ADR 41) served Mistral Vibe's Chat Completions endpoint through dsh's pi-ai adapter using pi-ai's `openai-completions` protocol. Mistral Vibe streams reasoning and answer text as structured content blocks inside `choice.delta.content`: an array holding thinking blocks, whose `thinking` field is a nested array of text parts, and text blocks. `mistral-5-0-nano` returns such blocks for every turn with reasoning. `openai-completions` expects `delta.content` to be a string, so the first block reached dsh's assistant stream as a non-string text delta and the turn failed with `text-delta text must be a string`.

## Decision Drivers

* The Route should keep spending the Vibe monthly budget with the `x-metadata` header and the Vibe Code catalog.
* It should parse Vibe's structured thinking and text deltas, including replaying them in later turns and tool calls.
* It should keep using dsh's pi-ai adapter and the existing model catalog.

## Considered Options

* Use pi-ai's `mistral-conversations` protocol for the `mistral-vibe` Route
* Keep `openai-completions` and normalize the stream in the Bundle
* Keep `openai-completions` and only support models that send string deltas

## Decision Outcome

Chosen option: "Use pi-ai's `mistral-conversations` protocol for the `mistral-vibe` Route", because it is pi-ai's implementation of the same `/v1/chat/completions` endpoint and already parses structured content blocks, replays thinking, and streams tool calls; it keeps the Vibe base URL, headers, model list, and reasoning levels.

* The Route's models use `api: "mistral-conversations"` with base URL `https://api.mistral.ai` (pi-ai appends `/v1/chat/completions`), the `x-metadata` Vibe header, and `compat.supportsStrictMode: false` (no strict tools). `max_tokens` and `reasoning_effort` are sent as the Mistral protocol does; the catalog and quota sources are unchanged.
* The Bundle's `piProvider` registers the `mistral-conversations` API alongside Anthropic Messages and Chat Completions.

### Consequences

* Good, because reasoning models such as `mistral-5-0-nano` stream thinking and text again, and tool calls and multi-turn replays work against the Vibe endpoint.
* Bad, because the Route depends on pi-ai's Mistral protocol implementation, which must stay compatible with Vibe's structured content blocks.

### Confirmation

A unit test serves a local Vibe-style stream with structured thinking and text blocks through `piProvider` and asserts the `mistral-conversations` protocol parses it, sends `max_tokens`, `reasoning_effort`, the `x-metadata` header, and no `store`. Against the live Vibe endpoint, `mistral-5-0-nano` streamed reasoning, text, a tool call, and a second turn with the tool result using the same model and header.

## Pros and Cons of the Options

### Use pi-ai's `mistral-conversations` protocol

* Good, because it matches Mistral's native Chat Completions format, including structured thinking and text blocks.
* Good, because the Bundle already dispatches pi-ai protocols per model.
* Bad, because it ties the Route to a Mistral-specific pi-ai protocol.

### Keep `openai-completions` and normalize the stream

* Good, because the Route would stay on the generic protocol.
* Bad, because it requires wrapping pi-ai's stream and duplicating Vibe's content-block format and thinking replay rules.

### Keep `openai-completions` and restrict models

* Good, because it needs no code.
* Bad, because the reasoning models the Vibe catalog offers, including `mistral-5-0-nano`, would remain broken.

## More Information

The live check on 2026-12-19 sent `mistral-5-0-nano` a streaming Chat Completions request and observed `delta.content` arrays of `thinking` and `text` blocks before a string delta. pi-ai's `mistral-conversations` protocol calls the same `v1/chat/completions` path as `openai-completions` and is the implementation the built-in `mistral` provider uses.
