---
number: 53
title: Extract auto memory with edit operations and a range cursor
status: accepted
date: 2026-12-20
links:
- target: 40
  kind: amends
- target: 55
  kind: amendedby
- target: 57
  kind: amendedby
---

# Extract auto memory with edit operations and a range cursor

## Context and Problem Statement

ADR 40's extraction phase logged one model call that returned a strict JSON list of whole-topic
upserts, compared a project-wide snapshot before applying them, and tracked completed turns in a
process-local queue. In practice, a completed turn triggered an extraction that had to return the
complete body of every changed topic. A long-lived project-status topic grew to about 6 KB, and an
update needed 1,600–1,950 output tokens against the 2,048-token cap. The extraction then failed with
`finish: max-tokens`, threw away the partial response and usage, did not retry, and dropped the
failed turn. The same session hit max-tokens seven times. Other runs failed on raw control
characters inside a JSON string or a description over 240 characters and spent the single repair
retry on those mechanical problems.

At the same time, the queue (`pendingTurns`, capped at eight) never matched ADR 40's cursor design:
a failed turn queued behind newer turns could apply stale state after newer state, and discarding
old queued turns silently lost memories. The snapshot check also covered every topic in the
project, so another agent in the same repository changing an unrelated topic caused the whole
extraction to be skipped as a conflict.

The extraction should still be one logged JSON request through the existing memory store, not a
general file-editing agent. It should emit small changes instead of rewriting growing topics, keep
the extraction bounded in size, never drop a failed range immediately, and avoid unrelated writers
causing conflicts.

## Decision Drivers

* Keep the single validated memory store, dedicated memory tools, dsh plugin records, and no
  sandbox writable root from ADR 40.
* Make every extraction response fit a defined output budget without asking the model to echo an
  entire growing topic on every change.
* Keep the newest conversation state when one extraction covers several turns, and never apply an
  older turn after a newer one.
* Recover from output-limit truncation and mechanical validation failures with at most one repair
  request, while preserving audit details.
* Avoid silent topic freezing and full-project conflict checks when unrelated topics change.
* Keep extraction failures visible in the Memory panel without injecting them into the main
  agent's conversation.

## Considered Options

* Minimal output-cap increase and repair retry while keeping whole-topic upserts and the turn queue
* Single JSON calls with per-topic create/edit/replace operations, per-topic base versions, and a
  range cursor
* Two-phase calls (a small planner response followed by one content call per changed topic)
* A bounded extraction agent loop using the memory tools instead of generic file tools
* Generic file write/edit tools on the memory directory

## Decision Outcome

Chosen option: "Single JSON calls with per-topic create/edit/replace operations, per-topic base
versions, and a range cursor", because it removes repeated whole-body rewrites and the stale-turn
queue while preserving the single store, one logged request per attempt, and all-or-nothing writes.
Raising the cap and retrying alone leaves the growing-log and queue problems in place. Two-phase
calls double the requests on turns that save nothing, and an agent loop multiplies requests for a
default-on feature, makes writes sequential, and breaks ADR 40's Router separation. Generic file
tools remain rejected for the reasons in ADR 40.

**Extraction operations and limits.**

* Extraction returns an `operations` array with at most four operations. Each operation is:
  * `create`: a new topic with name, optional title, description, type, and body.
  * `edit`: an existing topic with optional title, description, and type, plus a non-empty list of
    old_text/new_text replacements. Each `old_text` must appear exactly once in the base body;
    an empty `new_text` deletes the passage.
  * `replace`: a complete topic replacement, allowed only when the existing body is at most 2,000
    bytes; larger topics use edit.
* Extraction adds at most 6,000 bytes of new body text per response. The resulting body of any
  topic is capped at 8,000 bytes, below the 16,000-byte existing-body input budget, so an
  extraction-managed topic cannot silently fall out of future prompts and freeze. Descriptions
  over 240 characters are collapsed/truncated for extraction rather than rejected; the main
  agent's `memory_save` still rejects them. Raw JSON control characters inside string literals are
  escaped before parsing.
* `EXTRACTION_MAX_OUTPUT_TOKENS` is 4,096. A max-tokens finish records the partial response text
  and usage (including `reasoningTokens`) before repair or failure.
* Each extraction run makes at most two requests. A max-tokens finish, an invalid response, or a
  model-caused operation validation error may use the second request as a repair, which asks for
  at most one minimal operation within the byte limit. Transport/API failures do not consume the
  repair request.
* When the resolved model exposes reasoning efforts, extraction passes the lowest effort as
  `reasoningEffort` and records it in the request plugin record before dispatch.

**Store and conflicts.**

* `applyExtractionChanges` receives a map of the target topic's base version (only for topics whose
  bodies were offered to extraction) instead of a project-wide snapshot. Inside the project lock it
  checks only each target: creating an existing name is `EXISTS`, an edit/replace with a changed or
  removed target is `CONFLICT`, and a target not offered for update is `NOT_FOUND`. Unrelated topic
  changes no longer fail the extraction.
* Every operation is normalized, edited against its base body, checked for secrets and limits, and
  rendered into memory before the first file write. Commit failures leave existing files intact,
  and the generated index is written only after the topic files.

**Range cursor.**

* `MemoryController` replaces `pendingTurns` with a process-local cursor, initialized at the latest
  completed turn on session start, resume, and rewind. A run extracts completed turns in
  `(cursor, latest completed turn]`; if the range exceeds the input budget, older content is
  dropped so newer turns remain.
* The cursor advances for saved, nothing, skipped (main agent wrote memory, no prose, conflict),
  and extraction disabled/mode-skipped ranges. An error leaves the cursor in place so a later
  completed turn retries the same range together with newer turns. After two consecutive failed
  runs for the same cursor, the controller advances the cursor and records the discarded turn
  range (`from`–`to`) in the latest outcome.
* Extraction results record attempts, final finish reason, usage with reasoning tokens, and any
  discarded range. The Memory panel shows these fields. Auto-save failures are not injected into
  the main agent's conversation; the chat footer card and Memory panel remain the user surfaces.

**Prompt.**

* The extraction prompt tells the model not to write per-run status logs, metrics, balances,
  commit hashes, run timestamps, or session IDs, and to keep project memories to durable goals,
  decisions, and constraints. It describes the create/edit/replace schema and the extraction byte
  limits, and continues to forbid editing topics whose bodies were omitted.

### Consequences

* Good, because a long-lived topic is updated with a small replacement instead of echoing its whole
  body, so ordinary updates stay far below the output cap.
* Good, because a truncated or invalid extraction gets one informed repair request and a failed
  range is retried with newer turns in chronological order instead of being silently dropped or
  applied out of order.
* Good, because unrelated writers no longer cause false conflicts, while a target changing during
  extraction is still detected under the lock.
* Good, because failed turns, attempts, finish reasons, reasoning usage, and discarded ranges are
  visible in the panel; max-tokens runs keep their partial response and token usage for debugging.
* Bad, because extraction now depends on exact `old_text` matches; a model that copies the passage
  poorly consumes its repair request and may still fail.
* Bad, because the cursor and consecutive-failure count are process-local, so restarting the
  session resets the cursor to the tail and does not backfill a failed range from a previous
  process.
* Bad, because two requests are possible on failure, and the extraction response schema is
  stricter and more complex than whole-topic upserts.
* Bad, because update crawling across a range can include prose from intermediate turns (including
  turns that did not complete), since user messages are not tagged with a turn number.

### Confirmation

Unit tests cover range scanning, newest-content truncation, operation parsing (create/edit/replace),
control-character repair, description truncation, extraction byte limits, and the prompt's policy
text. Store tests cover per-topic base versions, unrelated-topic changes, `EXISTS`/`CONFLICT`/
`NOT_FOUND`, unique `old_text` matching, replace-body and result-body limits, all-or-nothing
validation, secret rejection in edits, and outcome persistence with attempts, finish, reasoning
tokens, and discarded ranges. End-to-end tests cover a max-tokens extraction followed by a
successful edit on repair, a conflicting target topic, and a range retried after failure then
discarded and recorded after two failed runs. Panel state schema tests serialize the new outcome
fields. `bun run check` rebuilds the embedded Bundle and runs all checks.

## Pros and Cons of the Options

### Minimal output-cap increase and repair retry

* Good, because it is the smallest code change and can recover the immediate max-tokens failure.
* Bad, because whole-topic rewrites of growing topics keep spending most of the output budget and
  will hit the new cap again.
* Bad, because the turn queue can still apply stale turns out of order and drop failed turns.

### Single JSON calls with edit operations and a range cursor

* Good, because it keeps one logged request per attempt, one validated store, and all-or-nothing
  writes.
* Good, because small edits and a range cursor fix both the cost/failure cause and the ordering
  problem.
* Bad, because exact replacement matching and byte limits add repair cases the model must handle.

### Two-phase calls (planner then per-topic content)

* Good, because each content response is bounded to one topic.
* Bad, because even turns that save nothing pay two requests, and the writer still needs edit or
  full-body semantics anyway.

### Bounded extraction agent loop using memory tools

* Good, because it can read and update each topic incrementally.
* Bad, because every step needs request/tool-schema logging, writes become sequential, a
  default-on feature multiplies cost, and child-agent use conflicts with ADR 40's Router isolation.

## More Information

This ADR amends ADR 40's extraction phase: whole-topic upserts become create/edit/replace
operations, the project-wide snapshot check becomes per-topic base-version checking, the single
repair retry also covers max-tokens finishes, and the process-local turn queue becomes a range
cursor with discarded-range reporting. ADR 40's memory store, dedicated tools, generated index,
prompt sections, logging, and mode rules remain in force. ADR 55 turns extraction off by default;
ADRs 48 and 51 still govern the footer card, and ADR 40's log records now include attempts,
finish, partial responses, reasoning usage, and discarded ranges.
