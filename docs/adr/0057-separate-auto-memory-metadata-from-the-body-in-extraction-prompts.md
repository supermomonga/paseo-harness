---
number: 57
title: Separate auto-memory metadata from the body in extraction prompts
status: accepted
date: 2026-12-20
links:
- target: 53
  kind: amends
---

# Separate auto-memory metadata from the body in extraction prompts

## Context and Problem Statement

ADR 53's extraction prompt rendered each topic as one block with `title:`, `type:`, `modified:`,
`description:`, and `body:` lines. A model updating a 5.6 KB topic first tried `replace`, which
the 2,000-byte limit rejected, then used the repair request to send an `edit` whose `old_text` was
the topic's metadata lines (`title:`, `type:`, `modified:`, `description:`). Edits are matched
against the body only, so the repair failed with `could not find old_text` and the memory was left
unchanged. The prompt also offered no clean way to change only title, description, or type on a
topic too large for `replace`, because `edit` required at least one body replacement.

## Decision Drivers

* Keep ADR 53's exact-match `edit` operations and the 2,000-byte `replace` limit.
* Make it unambiguous that metadata lines are not part of the body that `old_text` matches.
* Let an extraction update topic metadata without inventing a body edit or falling back to `replace`.
* Give the single repair request enough specific guidance to recover from a mismatched `old_text`.

## Considered Options

* Only add a warning to the system prompt and keep the current topic rendering
* Separate metadata and body visibly in the prompt, guide the repair request, and allow metadata-only edits
* Raise or remove the `replace` body limit for large topics
* Fuzzy-match or strip metadata from mismatched `old_text` values in the store

## Decision Outcome

Chosen option: "Separate metadata and body visibly in the prompt, guide the repair request, and
allow metadata-only edits", because it addresses the misreading directly without weakening exact
body edits or letting extraction rewrite whole growing topics.

* `buildExtractionPrompt` renders each topic's metadata as a labeled, bulleted block marked as not
  part of the body, followed by a separately labeled body section that says `old_text` must be
  copied verbatim from it. The system prompt forbids including metadata lines in `old_text`.
* `edit` accepts an empty or omitted `edits` list when at least one of `title`, `description`, or
  `type` is present, and the store applies the metadata change with the body unchanged.
* The repair request (`buildExtractionRepairText`) repeats that `old_text` comes only from the body
  and that metadata-only changes use the edit operation's fields with empty `edits`.
* When a missing `old_text` contains lines matching the target topic's metadata, the store reports
  that it used topic metadata rather than body text, and the repair request includes that message.
* Fuzzy matching and automatic stripping of metadata remain rejected: they would hide prompt/model
  errors and make exact edits unpredictable.

### Consequences

* Good, because metadata-only updates no longer need a synthetic body edit or a large `replace`.
* Good, because repair errors now explain the metadata/body distinction in both the store message
  and the repair request.
* Bad, because the prompt is slightly longer per topic and the extraction schema accepts one more
  operation shape to test.

### Confirmation

Unit tests cover metadata-only edit parsing, the labeled prompt sections, the repair guidance text,
applying metadata-only edits, and the specific error for metadata-shaped `old_text`. Existing
extraction tests continue to cover body edits, limits, conflicts, and the repair flow.
