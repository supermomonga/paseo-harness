---
number: 66
title: Manage dsh plugins and Skills with dsh's plugin manager, a pinned pnpm, and the skills CLI
status: accepted
date: 2026-12-30
links:
- target: 10
  kind: amends
- target: 29
  kind: amends
- target: 47
  kind: amends
- target: 65
  kind: relatesto
---

# Manage dsh plugins and Skills with dsh's plugin manager, a pinned pnpm, and the skills CLI

## Context and Problem Statement

Harness Profiles (ADR 65) are useful when users can put dsh plugins and Skills into them. dsh plugins
are npm packages with a dsh bundle, published on npm, in Git repositories, as tarballs, or kept in a
local folder. dsh manages them in its CLI and web app with a plugin manager that runs `pnpm`, which
the Managed Runtime does not have (ADR 10, ADR 29). Skills are folders with a `SKILL.md`, which users
collect mostly from Git repositories with the `skills` CLI.

Who installs, updates, and removes both from Paseo's settings screen, and how much may third-party code
do before the user agreed to it?

## Decision Drivers

* The result is what dsh itself would write, so that dsh's checks, watching, and later versions apply.
* The Managed Runtime stays reproducible, and the plugin does not depend on what is on the daemon's
  `PATH` (ADR 10, ADR 29).
* No install script runs, and no version outside a plugin's stated range loads, without the user's
  answer (ADR 31).
* Read Only stays safe when an added plugin brings tools that dsh's sandbox does not know (ADR 47).
* A change goes on when the settings screen is closed, and one change at a time touches the folders.
* The user's own `~/.agents`, global npm packages, and pnpm settings are not changed.

## Considered Options

* dsh's plugin manager with a pinned pnpm, and the pinned `skills` CLI with links
* Copy packages and Skills with code of this plugin, without pnpm or the CLI
* Use the `pnpm` and `npx` on the daemon's `PATH`

## Decision Outcome

Chosen option: "dsh's plugin manager with a pinned pnpm, and the pinned `skills` CLI with links",
because it leaves resolution, build approval, version checks, and activation to the tools that own
them, at versions this plugin was tested with.

* **Managed Runtime.** pnpm and `skills` are a required part of it, installed with `npm ci` from a
  second lockfile, `packages/provider/runtime/tools`, embedded like dsh's (ADR 29). `bun run
  lock:tools` updates it after a change of `MANAGED_TOOLS`. Existing installations have to run
  **Install** once more after the update. `PASEO_HARNESS_TOOLS` names a directory with both for users
  who run their own dsh.
* **dsh plugins.** Installing, enabling, updating, configuring, and removing go through dsh's plugin
  manager and config editor in a settings process that runs the profile in question, with the pinned
  pnpm first in its `PATH`. The screen edits a plugin's settings as YAML, and the plugin's own schema
  accepts or refuses them. Added, changed, and removed plugins reach running agents; a new version of a
  loaded plugin is used from the next start of an agent's process.
* **Repositories.** A repository or folder is searched for dsh bundles and Skills, and the user picks
  from the list. A plugin from a repository is pinned to the commit that was read, with its folder.
  "Check for updates" runs only when pressed, and compares the pinned commit with the default branch.
  Addresses are checked against known forms before they reach `git` or pnpm.
* **Questions.** A change stops with a question when it needs an answer, and the same change with the
  answer continues: which packages may run install scripts, whether to run a plugin outside the dsh
  versions it names, and whether a plugin that goes to Global leaves the profiles that have it. An
  approval of a version is for that version of the plugin on that version of dsh, kept as dsh's own
  version exemption.
* **dsh's own optional plugins.** The screen offers only the ones checked to work without dsh's web
  app: Session search and the badge Skill.
* **Skills.** The `skills` CLI installs into `skills-store` in the Harness Home, and Global and the
  profiles use a Skill through a symbolic link in the folder dsh reads for them. A Skill in a folder of
  the user's is linked straight to that folder. Skills that dsh reads for every profile, in
  `~/.agents/skills` and the Harness Home's `skills`, are listed too, and are turned off by name rather
  than moved. The CLI runs with its usage reporting turned off.
* **Permissions.** In Read Only, a tool from an added plugin asks before it runs, with "Allow for this
  session", because its effects are unknown to the sandbox. In the other modes such a tool follows the
  mode as MCP tools do.

### Consequences

* Good, because the profile folders are ordinary dsh profiles, which dsh's CLI can also read.
* Good, because plugins stay pinned by version or commit until the user updates them.
* Good, because the version checks name what is missing, instead of an agent that fails to start: a
  plugin that is refused or fails is left out, and the agent's timeline says why.
* Good, because one stored copy of a Skill serves every profile that uses it.
* Bad, because dsh plugins and install scripts run with the user's rights. The screen says so, but
  cannot limit them; the sandbox covers commands, not the code of plugins.
* Bad, because every existing installation has to install the runtime again after this update.
* Bad, because the Managed Runtime downloads two more tools, and each has a version to keep up with.
* Neutral, because the CLI fetches some repositories through skills.sh instead of from GitHub.

### Confirmation

`bun run check` compares the embedded lock with the committed one. End-to-end tests use the real dsh,
pnpm, and `skills` at the pinned versions, each in a Harness Home of its own: adding, configuring, and
removing a plugin while an agent runs; moving one to Global; the questions about versions and install
scripts, also one after the other; listing, pinning, and updating a repository's plugins and Skills;
session search; and the confirmation in Read Only. Unit tests cover the addresses that are refused,
the search of folders, the links, and the approvals the screen passes on.

## Pros and Cons of the Options

### dsh's plugin manager with a pinned pnpm, and the pinned `skills` CLI with links

* Good, because it is the same code path as dsh's own app.
* Bad, because its behavior changes with dsh, pnpm, and `skills` updates.

### Copy packages and Skills with code of this plugin

* Good, because nothing more has to be installed.
* Bad, because plugins have dependencies, peer dependencies, and build steps, so this would become
  another package manager. The Bundle can be written without pnpm (ADR 12) only because it has none.

### Use the `pnpm` and `npx` on the daemon's `PATH`

* Good, because the runtime stays as it is.
* Bad, because the daemon often has neither on its `PATH`, their versions differ, and `npx` runs
  whatever version is newest at that moment.

## More Information

ADR 65 covers the profiles these plugins and Skills go into.
