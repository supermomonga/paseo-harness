---
number: 63
title: Recover from pi-ai's silent output clamp with a context-overflow error
status: accepted
date: 2026-12-29
---

# Recover from pi-ai's silent output clamp with a context-overflow error

## Context and Problem Statement

A long session on the 1,048,576-token Fireworks Nexus DeepSeek V4.1 Flash 1214 route stopped producing replies. Its last turns ended with `max-tokens` after 9,650, 5,968, 3,873, 26, and finally 1 output token, although the provider-reported context was only about 919,974 tokens and dsh's 90% compaction threshold (943,718) had not been reached.

dsh's pi-ai adapter converts replayed assistant messages with `usage: emptyPiUsage()` and `timestamp: 0`, so pi-ai 1.12's `estimateContextTokens` cannot anchor on the last real usage and prices the whole history at 3.5 characters per token. This session's English, code, and JSON content tokenizes at about 3.97 characters per token, so the estimate was about 124.5k tokens (13.5%) high. pi-ai's `clampMaxTokensToContext` then lowered `max_tokens` to `max(1, contextWindow - estimate - 4096)`; the provider correctly answered with a one-token `max_tokens` finish.

dsh's own `fitOutputCap` did not annotate that finish because the request carried no `maxTokens` (bundled pi-ai routes left `configuredMaxTokens` empty), so `dsh-compaction-basic` did not take its `max-tokens` cut-recovery path. Even if it had, a compaction summary request would have been clamped the same way and failed with an empty summary, because its small summary cap made dsh's fitting leave it unannotated.

## Decision Drivers

* A long session must recover on its own instead of ending every turn on one token.
* The provider is behaving correctly; the fix belongs in the Bundle's dsh integration.
* Do not change the managed dsh or pi-ai packages or their lockfiles.
* Leave auxiliary one-shot requests (memory extraction, session titles, translations) to their own `max-tokens` handling.

## Considered Options

* Patch the managed runtime's pi-ai estimator or dsh-llm-pi-ai history conversion
* Lower dsh's compaction threshold or inflate the model context window
* Give dsh each bundled model's output cap and turn a silent clamp into the context-overflow error dsh already recovers from

## Decision Outcome

Chosen option: "Give dsh each bundled model's output cap and turn a silent clamp into the context-overflow error dsh already recovers from", because it uses dsh's existing compaction and retry paths without changing the pinned runtime or provider limits.

* `registerPiRoute` fills `configuredMaxTokens` from each served model's `maxTokens`. dsh now materializes that cap and its own `fitOutputCap` lowers and annotates a cut turn (`reason.maxTokens`), which `dsh-compaction-basic` already retries after an overflow compaction.
* The Bundle registers an `llm/stream` waterfall listener for ordinary conversation requests (`purpose` absent) and compaction summaries (`purpose: "compaction"`). When a `max-tokens` finish has no dsh cap annotation, the prompt is at least 70% of the model's context window, and the output is well below the requested cap (or, without a known cap, below 10% of the remaining room), the listener replaces the finish with `CONTEXT_WINDOW_EXCEEDED`.
* `dsh-compaction-basic` then compacts and retries the turn. For a compaction summary, the same error reaches `summarizeCompaction`, whose `inputLimit` omits the oldest input and retries until the summary fits.
* A genuine output cap (output at least 90% of the request's cap), a context away from the window, a finish dsh already annotated on an ordinary turn, and auxiliary request purposes pass through unchanged.

### Consequences

* Good, because the observed one-token turns now trigger compaction and retry instead of silently ending every turn.
* Good, because the fix ships in the Bundle and needs no dsh or pi-ai patch or lockfile change.
* Good, because a compaction summary that is still too large shrinks by omitting older messages rather than failing outright.
* Bad, because the detector is a heuristic over provider-reported usage and the context window; an unannotated `max-tokens` at a very full window with a small output is treated as context overflow even if a provider stopped for another reason.
* Bad, because auxiliary one-shot requests still rely on pi-ai's clamp and their own handling.

### Confirmation

Unit tests cover the observed 919,973-prompt / 1-token and 909,799-prompt / 9,650-token cuts, a genuine 32,768-token cap, a low-context `max-tokens`, a dsh-annotated cut, a compaction summary, unknown model caps, other finishes, and an auxiliary memory-extraction purpose. `bun run check` builds the Bundle, typechecks it, and runs the Bundle and Provider tests.

## Pros and Cons of the Options

### Patch the managed runtime

* Good, because it fixes the estimator and history conversion at their source.
* Bad, because ADR 29 installs dsh exactly from its locked packages; patching them breaks that guarantee and every dsh update.

### Lower the compaction threshold or inflate the context window

* Good, because it is a small configuration change.
* Bad, because the overestimate depends on the content's characters per token, so a fixed threshold or inflation still fails for some histories and wastes usable context for others.

### Bundle-side cap and context-overflow guard

* Good, because it uses dsh's existing recovery and compaction paths and does not touch the pinned runtime.
* Good, because the compaction summary's own clamp becomes an input-size retry.
* Bad, because it depends on a heuristic near the context window.

## More Information

The affected session was `4ac6400c-3aad-4306-9b75-ef42f9d3c882` on agent `450cdcb8-0529-4d8c-a262-249ef183aa68`. pi-ai 1.12.0's `clampMaxTokensToContext` and `estimateContextTokens` are in the Managed Runtime's `@earendil-works/pi-ai`; dsh's `replayedAssistant` is in `@deepseek-ai/dsh-llm-pi-ai`; the overflow retry is in `@deepseek-ai/dsh-compaction-basic`.
