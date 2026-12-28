---
number: 21
title: Set the goal round limit on an Agents tab through dsh's config editor
status: accepted
date: 2026-12-01
links:
- target: 17
  kind: amends
- target: 23
  kind: amendedby
---

# Set the goal round limit on an Agents tab through dsh's config editor

## Context and Problem Statement

A dsh goal runs round after round until the agent completes it, and stops at a round limit. dsh's `/goal` command takes no limit: each goal gets the `goal` plugin's `defaultMaxGoalRounds`, 256 unless the profile sets it, and keeps it for its life. The only way to change it was to edit the profile's `cordis.patch.yml` by hand. dsh accepts any positive whole number.

ADR 17 writes settings through dsh's settings service. That service edits only volatile fields, those a running process applies at once, and `defaultMaxGoalRounds` is not one: the service neither lists nor writes it. The settings service itself writes through dsh's config editor, which edits any field of a profile entry, checks the result against the plugin's schema, keeps the patch file's comments, and removes the entry's row when the result equals the inherited configuration.

How should the plugin let the user change the limit?

## Decision Drivers

* The limit should be changeable from Paseo, like the model providers.
* Writes should keep dsh's validation and the patch file's comments, as ADR 17's do.
* The screen should not suggest that a change reaches goals or agents it does not reach.

## Considered Options

* dsh's config editor, from a new Agents tab
* Edit `cordis.patch.yml` from the plugin
* Pass a limit with each goal the plugin creates

## Decision Outcome

Chosen option: "dsh's config editor, from a new Agents tab", because it is how dsh itself writes plugin configuration, and it reaches every goal, including those `/goal` and the model's goal tool create.

* The admin actions `goals.settings` and `goals.apply` read the `goal` entry's inherited and own configuration through `configEditor.configuration()`, and write through `configEditor.edit()`: a whole number of 1 or more, or nothing to return to the inherited value (dsh's 256). A write from a screen that read an older value is refused.
* The plugin's settings gain an **Agents** tab with a **Goals** section: the round limit, empty for dsh's default, with a button to return to it.
* A goal keeps the limit it was created with. The limit is not volatile; with dsh's profile configuration reload enabled (dsh 0.4), changing it restarts the goal plugin in running sessions, and goals created after the reload use the new default. The screen still says that agents started after a change use it.

### Consequences

* Good, because the limit is set from Paseo, validated by dsh, and written where dsh's own tools write it.
* Good, because the Agents tab has room for other agent behavior later.
* Bad, because changing the limit restarts the goal plugin in running sessions, and goals already created keep their cap.
* Bad, because the plugin relies on the config editor's interface, which dsh does not document for plugins.

### Confirmation

An end-to-end test sets the limit to 1000 in a throwaway Harness Home, finds it in the profile patch, has a stale write and a zero refused, and returns it to 256 with the patch line gone. In Paseo, the Agents tab saved 1000, a goal created in a new agent showed "Round 1/1000", and "Use default" left the patch as it was before.

## Pros and Cons of the Options

### dsh's config editor, from a new Agents tab

* Good, because dsh validates and writes it as it writes its own settings.
* Bad, because it uses an interface outside the settings service.

### Edit `cordis.patch.yml` from the plugin

* Good, because it needs nothing from dsh.
* Bad, because it skips dsh's validation and file lock, and may lose the file's comments.

### Pass a limit with each goal the plugin creates

* Good, because it would apply at once.
* Bad, because `/goal` and the model's goal tool create goals without the plugin, so most goals would keep 256.
