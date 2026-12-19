---
number: 22
title: Name and order the modes as dsh Web does, and default to Workspace Write
status: accepted
date: 2026-12-01
links:
- target: 16
  kind: amends
- target: 47
  kind: amendedby
---

# Name and order the modes as dsh Web does, and default to Workspace Write

## Context and Problem Statement

ADR 16 maps the paseo-harness modes to dsh's permission presets: Ask (`workspace-write`, with the Bundle confirming tools that are not read-only), Auto (`workspace-write`), Auto review (`auto`), and Full access (`danger-full-access`), with Ask as the default. Their names came from the first release and say whether the agent asks, not which preset they use.

dsh Web names the presets and lists them in this order: Read Only, Workspace Write, Full access, and, once enabled, Auto review with an experimental badge. dsh-base configures a `read-only` preset (read-only sandbox, approvals on request), which paseo-harness did not offer, and new dsh sessions start in Workspace Write. A user moving between dsh Web and Paseo met different names for the same preset, and Auto in Paseo was Workspace Write in dsh Web.

How should the modes be named, ordered, and defaulted?

## Decision Drivers

* The same preset should carry the same name in dsh Web and Paseo.
* Ask, which confirms each tool and has no dsh counterpart, should stay available.
* Agents saved with an earlier mode ID should keep working.

## Considered Options

* dsh Web's names and order, with Ask after Workspace Write
* dsh Web's names and order, with Ask first
* dsh Web's four modes only, without Ask
* Keep the first release's names

## Decision Outcome

Chosen option: "dsh Web's names and order, with Ask after Workspace Write", as the user chose, because the modes then read as dsh Web's, and Ask sits beside the preset it builds on.

* The modes are Read Only (`read-only`), Workspace Write (`workspace-write`), Ask (`ask`), Full access (`full-access`), and Auto review (`auto-review`), in that order. Their IDs follow the presets' names.
* New agents start in Workspace Write, as new dsh sessions do.
* Paseo draws a mode's icon only from its own set of shields and colors it by tier, so the modes use Paseo's own providers' choices: Read Only and Ask are safe (a checked shield, a shield with a question mark), Workspace Write and Auto review moderate (a plain shield, a shield with an ellipsis), and Full access dangerous (a crossed-out shield). Paseo also shows mode names in sentence case, such as "Workspace write".
* Paseo's mode menu has no badge, so Auto review's description starts with "Experimental." and says that each review spends tokens.
* Agents saved with the former `auto` mode open in Workspace Write, and the session reports the new ID so Paseo stores it. The former `plan` mode still opens in Ask with plan mode on (ADR 13). The `subagent` tool accepts the former IDs as well.
* Read Only and Workspace Write rely on dsh's sandbox: dsh refuses what it does not allow, and the agent may retry with wider access, which asks the user.

### Consequences

* Good, because a preset has one name across dsh Web and Paseo, and Read Only is now available.
* Good, because new agents behave as new dsh sessions do.
* Bad, because new agents no longer confirm each tool by default; Ask must be chosen for that.
* Bad, because the mode ID changes for agents saved as Auto.

### Confirmation

Unit tests check the IDs, names, presets, and order, and the former IDs. An end-to-end test checks the catalog's modes and default, that a write widened beyond Read Only's sandbox asks and, denied, writes nothing, and that an agent saved as Auto opens in Workspace Write.

## Pros and Cons of the Options

### dsh Web's names and order, with Ask after Workspace Write

* Good, because the names match dsh Web, and Ask follows the preset it extends.
* Bad, because the order differs from dsh Web by one entry.

### dsh Web's names and order, with Ask first

* Good, because dsh Web's own order stays unbroken.
* Bad, because Ask, the strictest mode with Read Only, sits apart from the preset it extends.

### dsh Web's four modes only, without Ask

* Good, because the menu matches dsh Web exactly.
* Bad, because no mode would confirm each tool.

### Keep the first release's names

* Good, because nothing changes for saved agents.
* Bad, because Auto in Paseo stays Workspace Write in dsh Web.
