---
number: 45
title: Edit the Harness Home's global AGENTS.md on the Plugins tab
status: accepted
date: 2026-12-19
links:
- target: 23
  kind: amends
- target: 65
  kind: amendedby
---

# Edit the Harness Home's global AGENTS.md on the Plugins tab

## Context and Problem Statement

Paseo Harness runs dsh with its own Harness Home as `DSH_HOME` (ADR 10). dsh's `dsh-agent-instructions` plugin loads the user-global chain first — `$DSH_HOME/AGENTS.md`, then the shared `$DSH_AGENTS_HOME/AGENTS.md` (default `~/.agents/AGENTS.md`) — and then the project chain from the repository root down to the working directory (`AGENTS.md`, `CLAUDE.md`, and their local overlays). The Plugins tab already edits dsh's built-in plugin settings (ADR 23) and the persona text and switches of dsh's system prompt (ADR 25), mostly through a short-lived admin dsh process and dsh's settings service or config editor. The global `AGENTS.md` is a plain file dsh reads itself, so until now it could only be changed by editing the file by hand. The user wants to edit the Harness Home's global `AGENTS.md` from the plugin settings screen.

## Decision Drivers

* The global instructions should be editable in Paseo, on the Plugins tab next to the other dsh plugin settings.
* The edit should write the same Harness Home file dsh reads, without touching the shared `~/.agents/AGENTS.md`, project-level `AGENTS.md`, or Paseo's System prompt.
* A save should not silently overwrite a file changed elsewhere after the editor opened, and should not save text dsh would trim away.
* The screen should work without starting or depending on a dsh admin process, as the file lives in the Provider Plugin's own Harness Home.

## Considered Options

* A Global instructions section on the Plugins tab, editing the Harness Home file through Provider Plugin RPCs
* Read and write the file through a new admin action inside dsh, as the other Plugins tab dialogs do
* Leave the file to external editors and only document its path

## Decision Outcome

Chosen option: "A Global instructions section on the Plugins tab, editing the Harness Home file through Provider Plugin RPCs", because the file belongs to the Harness Home the Provider Plugin manages (ADR 10), and editing it needs neither dsh's settings service nor the Bundle.

* The Plugins tab gains a **Global instructions** section after **Built-in dsh plugins**, with one **Global AGENTS.md** row showing the file's state (none yet, empty, or its line and byte counts; over-budget files warn) and an **Edit** dialog. The section loads and saves independently, so it still works when the built-in plugin settings cannot be read.
* The dialog shows the file's path, a multiline text box, a byte counter against the 65,536-byte limit, Save, and Cancel. If the draft is unchanged, Save closes without writing. Saving empty or whitespace-only text removes the file so dsh renders no empty instruction heading. Saving reports that agents use the text from their next request.
* The Provider Plugin server handles `instructions.global.settings` and `instructions.global.apply` directly, reading and writing `join(harnessHome(environment), "AGENTS.md")`. The client never sends a path. A read returns the path, content, SHA-256 revision (or `missing`), existence, bytes, and the limit. An apply takes the content and the revision the editor read, and refuses a mismatch with a message to close and reopen the editor.
* The limit is 65,536 UTF-8 bytes, matching `dsh-base`'s `dsh-agent-instructions` `maxBytes` for the user-global chain. Both the dialog and the server refuse a longer draft, so saved text fits dsh's budget. The shared `~/.agents/AGENTS.md` shares that chain budget when present, but this screen edits only the Harness Home file.
* Writes replace the file atomically and keep its mode; a new file is private (`0600`). An existing symlink is followed so a dotfiles-managed link stays a link; clearing the text removes only the Harness Home entry, leaving the link's target intact. A dangling link, a non-file entry, or a directory is refused with an actionable message.
* dsh's own loading rules apply: the Harness Home file comes before the shared root and the project chain, the more specific instructions take precedence, and a changed file reaches a running agent as `Updated instructions from: $DSH_HOME/AGENTS.md` at its next request. New and resumed sessions load the saved text as their baseline. The Bundle and Harness Profile do not change.

### Consequences

* Good, because the global instructions are editable from Paseo without another process start, even while the profile or runtime is missing.
* Good, because conflict checks, the dsh byte budget, and symlink handling prevent common ways an external editor and this dialog could clobber each other.
* Bad, because the 65,536-byte limit is a copy of dsh-base's configuration and must follow it if upstream changes.
* Bad, because a file changed while the dialog is open is not merged; the user must close and reopen the editor.
* Bad, because following a symlink writes outside the Harness Home by design, and the screen does not edit the shared `~/.agents/AGENTS.md` or a project's `AGENTS.md`.

### Confirmation

Unit tests cover the store and RPCs: a missing file, creation, update, a stale revision, the UTF-8 byte limit, removal on empty or whitespace-only text, writing through a symlink, a dangling link, and a directory in the file's place. An end-to-end test starts the real dsh in a throwaway Harness Home and checks that the first request carries the Harness Home's `AGENTS.md` before the project's, that a running session receives `Updated instructions from: $DSH_HOME/AGENTS.md` at its next request after the file changes, that a new session reads the new text, and that removing the file leaves only the project's instructions. In Paseo, the Plugins tab showed the Global instructions section and its editor saved sample text to that Harness Home's `AGENTS.md`, after which the row summarized the saved lines and bytes.

## Pros and Cons of the Options

### A Global instructions section on the Plugins tab, editing the Harness Home file through Provider Plugin RPCs

* Good, because the file and its conflict checks stay in the process that owns the Harness Home.
* Good, because the screen does not fail just because the runtime or profile is unavailable.
* Bad, because the Plugins tab now has two data sources and loading paths.

### Read and write the file through a new admin action inside dsh

* Good, because one Plugins tab RPC would return every row's data together.
* Bad, because every read or save would start a short-lived dsh process just to access a plain file.
* Bad, because the Bundle, which does not own the settings screen, would carry file editing logic and require a rebuild and embed.

### Leave the file to external editors and only document its path

* Good, because it needs no new screen or RPC.
* Bad, because the user asked to edit it from Paseo and would still need to find and open the Harness Home file.
