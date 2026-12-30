---
number: 23
title: Edit dsh's built-in plugin settings on a Plugins tab, and follow dsh's subagent limits
status: accepted
date: 2026-12-01
links:
- target: 21
  kind: amends
- target: 6
  kind: amends
- target: 24
  kind: amendedby
- target: 25
  kind: amendedby
- target: 32
  kind: amendedby
- target: 38
  kind: amendedby
- target: 45
  kind: amendedby
- target: 65
  kind: amendedby
---

# Edit dsh's built-in plugin settings on a Plugins tab, and follow dsh's subagent limits

## Context and Problem Statement

dsh Web's Plugins page configures dsh's own plugins: Shell (command timeout and output cap), Agent loop (parallel tool calls), Web search and fetch (providers and DeepSeek Search API results), and Subagent (recursion depth and how many run at once), and its General page turns the session log upload to the official DeepSeek API on or off, which dsh leaves on. Each page edits the plugin's volatile fields through dsh's settings service. paseo-harness showed none of them, so they could be changed only by editing the profile patch, and ADR 21 had just put the goal round limit on an Agents tab of its own.

Subagent differed further. The harness's `subagent` children (ADR 6) used fixed host limits, a depth of 1 and 8 running children per parent, so dsh's Subagent settings had no effect, and dsh counts its limit across every level under the main agent, not per parent.

How should the plugin offer these settings?

## Decision Drivers

* The settings should be reachable from Paseo under dsh Web's names.
* Writes should go through dsh's settings service, as ADR 17's do.
* A setting the screen offers should take effect.

## Considered Options

* A Plugins tab modeled on dsh Web's Plugins page
* Sections on the Agents tab
* A form generated from every plugin's schema

## Decision Outcome

Chosen option: "A Plugins tab modeled on dsh Web's Plugins page", as the user chose, because the same plugins then carry the same names and copy in both places.

* The plugin's settings tab **Plugins** lists Shell, Agent loop, Web search and fetch, Subagent, and Goal, each with its current values and an **Edit** dialog, and a switch for uploading the session log, on by default as in dsh. The Agents tab is gone; Goal moved here.
* The admin actions `plugins.settings` and `plugins.apply` read and write only the shown fields of `bash-sandbox` (or `pwsh-sandbox`), `agent-loop`, `web`, `web-deepseek-api`, `subagent`, and `session-log-deepseek` through dsh's settings service. A write to another namespace or field, or from a screen that read older settings, is refused. Goal keeps ADR 21's config editor.
* Web providers come from dsh's registry with dsh's descriptions; the four dsh ships show under dsh Web's names, as they declare none.
* The Bundle reads `maxDepth` and `maxActiveSubagents` from dsh's `subagent` settings when a session opens and uses them for its `subagent` tool and prompt, and sends them with each `child.create`. The host enforces them, counting running children under the same main agent at any depth, as dsh does; a depth of 0 turns subagents off.
* Subagent model selection is not offered: the harness's `subagent` already takes a provider and model (ADR 9).
* Settings edited through dsh's settings service are volatile, so running sessions pick them up on their next request. The Bundle reads the subagent limits when a session opens, so those apply to agents started afterwards.

### Consequences

* Good, because the settings dsh Web offers for these plugins are reachable from Paseo, and the subagent limits now follow dsh's.
* Good, because unknown namespaces and fields cannot be written through the tab.
* Bad, because each dialog repeats dsh Web's copy, which can drift from dsh's.
* Bad, because the Bundle's subagent limits apply only to agents started afterwards.

### Confirmation

Unit tests cover the drafts' settings operations and number parsing, and the host's limits from dsh's settings across levels. An end-to-end test reads the defaults (timeout 60,000 ms, output 64,000 bytes, depth 1, 8 at once, session log on, the `http` fetch provider), writes and clears the shell timeout in the profile patch, refuses a stale write, a field the tab does not show, and a namespace it does not edit, and finds dsh's limits in `child.create`. In Paseo, the tab listed the plugins, the Web dialog wrote DeepSeek Search API and then Automatic, leaving the patch as before, and a new agent with the subagent limit set to 3 answered that 3 children may run at once.

## Pros and Cons of the Options

### A Plugins tab modeled on dsh Web's Plugins page

* Good, because names and copy match dsh Web.
* Bad, because each plugin needs its own dialog.

### Sections on the Agents tab

* Good, because one screen shows everything.
* Bad, because it departs from dsh Web's layout.

### A form generated from every plugin's schema

* Good, because it covers every volatile field without code per plugin.
* Bad, because schemas carry no labels or explanations, and some fields, such as keys and providers, need more than a text box.
