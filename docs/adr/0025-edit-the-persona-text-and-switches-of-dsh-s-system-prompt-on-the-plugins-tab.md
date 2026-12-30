---
number: 25
title: Edit the persona text and switches of dsh's system prompt on the Plugins tab
status: accepted
date: 2026-12-01
links:
- target: 23
  kind: amends
- target: 65
  kind: amendedby
---

# Edit the persona text and switches of dsh's system prompt on the Plugins tab

## Context and Problem Statement

dsh assembles an agent's system prompt from fixed parts and a few a deployment may change through the `system-prompt` plugin: `personaPrefix` (before dsh's own guidance; the Bundle sets "You are a coding agent powered by the {{model}} model, running inside Paseo."), `personaSuffix` (after it), `includeHarnessIdentity` (the line "You are an AI agent powered by DeepSeek Harness."), and `includeRuntimeContext` (runtime-context snapshots in the history). The persona texts are templates whose only variables are `{{model}}` and `{{provider}}`; a malformed or unknown reference makes dsh fail to assemble the prompt, so the session cannot start. When this ADR was written none of these fields was volatile; dsh 0.4 made all four volatile.

Paseo already passes its own system prompt (Settings → Tools & prompts → System prompt, and agent profiles) to the provider, and the Bundle adds it as "Instructions from Paseo". That adds instructions, but cannot change dsh's persona or switches.

How should the user change these?

## Decision Drivers

* The persona and switches should be editable from Paseo, next to the other dsh plugins (ADR 23).
* A template dsh would refuse should never be saved.
* The screen should say what it cannot change, and where Paseo's own instructions go.

## Considered Options

* A System prompt dialog on the Plugins tab, through dsh's config editor
* Leave it to Paseo's System prompt and agent profiles
* Replace dsh's guidance with a prompt of the plugin's own

## Decision Outcome

Chosen option: "A System prompt dialog on the Plugins tab, through dsh's config editor", because it changes exactly what dsh lets a deployment change, with dsh's own checks.

* The Plugins tab gains a System prompt row and dialog: the persona prefix and suffix as several-line texts, each with Reset to default, and switches for the identity line and the runtime context.
* `plugins.settings` reports the values in force, the base (dsh's defaults with the Bundle's prefix), the fields that differ, and the variables; `systemPrompt.apply` writes them through dsh's config editor, as ADR 21 does, returning a reset field to the value it inherits. A stale screen is refused.
* A template is checked with dsh's own `renderPrompt` before it is written, so dsh's message names the reference it refuses; the dialog checks the same rules as the user types and disables Save.
* The dialog says that dsh's guidance and the tool descriptions stay fixed, that Paseo's System prompt also reaches paseo-harness agents, and that the Trajectory view shows the whole prompt.
* Agents started after a change use it. Since dsh 0.4 made all four fields volatile and the Bundle enables dsh's profile configuration reload, a running agent also picks up the change on its next request.

### Consequences

* Good, because the persona and switches change from Paseo without risking a prompt dsh cannot assemble.
* Bad, because dsh's config editor writes the whole entry, so the Bundle's prefix is copied into the user's patch until every field returns to its default.
* Bad, because the list of variables is the plugin's copy of dsh's; a variable dsh adds later is refused until the list follows.

### Confirmation

Unit tests check templates as dsh renders them, in the Bundle with dsh's renderer and in the dialog with its own check, and the changes the dialog sends. An end-to-end test reads the base with the Bundle's prefix, writes a suffix with `{{model}}` and turns the identity line off, refuses `{{user}}` with dsh's message and a stale screen, and resets both, leaving the patch without them. In Paseo, the dialog refused `{{user}}` before saving; with the suffix "Always end every reply with the single word PINEAPPLE on its own line.", a new agent's reply ended with PINEAPPLE; and Reset to default left the patch as it was.

## Pros and Cons of the Options

### A System prompt dialog through dsh's config editor

* Good, because it changes what dsh supports, validated by dsh.
* Bad, because it relies on the config editor, as ADR 21 does.

### Leave it to Paseo's System prompt and agent profiles

* Good, because it needs nothing new.
* Bad, because the persona and the identity line stay as the Bundle and dsh set them.

### Replace dsh's guidance with a prompt of the plugin's own

* Good, because everything becomes editable.
* Bad, because dsh's guidance describes its tools and conventions, and replacing it would drift from dsh with every release.
