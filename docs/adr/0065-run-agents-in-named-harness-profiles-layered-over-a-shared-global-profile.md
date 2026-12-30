---
number: 65
title: Run agents in named Harness Profiles layered over a shared Global profile
status: accepted
date: 2026-12-30
links:
- target: 5
  kind: amends
- target: 23
  kind: amends
- target: 25
  kind: amends
- target: 45
  kind: amends
- target: 9
  kind: amends
- target: 66
  kind: relatesto
---

# Run agents in named Harness Profiles layered over a shared Global profile

## Context and Problem Statement

Every paseo-harness agent runs in one dsh profile, `paseo-harness`, whose folder and Bundle the
Provider Plugin writes (ADR 5, ADR 12). dsh plugins, their settings, the persona text, and Skills
are therefore the same for every agent. Users want several profiles, such as one for reviews and one
for writing, each with its own dsh plugins, system prompt, and Skills, and a place for what every
profile should have. They want to choose the profile next to the model.

A dsh process runs one profile for its lifetime. dsh applies a profile's bundles, then the profile's
`cordis.patch.yml`, then `$DSH_HOME/cordis.patch.yml`, then the files given with `--patch`, and a
patch replaces a row's whole `config` instead of merging it. How should several profiles share one
set of settings, how does an agent get its profile, and what happens to the settings and agents that
exist today?

## Decision Drivers

* Existing settings, keys, and agents keep working without a migration step the user sees.
* What is shared is set once and reaches every profile, including ones created later.
* The profile is visible and chosen where the model is chosen, and it does not change by itself: an
  implicit "last used" choice would surprise users and differ between the app and the CLI.
* Agents created outside the app (the CLI, schedules, other agents) follow the same rule.
* Changes reach running agents, as today's settings do.
* Model providers, Model Routers, and API keys stay in one place.

## Considered Options

* A dsh profile for each Harness Profile, layered over the existing profile as Global
* One dsh profile, whose plugins and prompt the Bundle switches for each session
* A Harness Home for each Harness Profile
* One Paseo provider for each Harness Profile

## Decision Outcome

Chosen option: "A dsh profile for each Harness Profile, layered over the existing profile as Global",
because dsh already loads, watches, and isolates plugins by profile, and the shared settings can stay
where they are.

* **Global** is the existing dsh profile `paseo-harness`. No agent runs in it any more. All of
  today's settings stay in it, so everything set before this change becomes shared. Models, Model
  Routers, API keys, Memory, the built-in tools' settings, the global `AGENTS.md`, and the two
  switches of the system prompt exist in Global only.
* **A Harness Profile** is the dsh profile `paseo-harness-<id>`. Its display name can change; its ID
  is made once from the name and a random part, because agents and folders refer to it. `default`
  always exists and cannot be renamed or deleted. A profile has its own dsh plugins and their settings
  (ADR 66), persona prefix and suffix, Skills, environment variables, and a description. What is not a
  dsh file lives in `harness-profiles.json` in the Harness Home, readable by the user's account only.
* The Provider Plugin prepares a profile's folder before a session starts: its bundle list is
  dsh-base, the Bundle, Global's plugins, then the profile's own, and `profiles/node_modules` links to
  Global's packages, so nothing is installed twice. Global's plugins cannot be turned off in a profile,
  and one plugin is either in Global or in profiles, not in both.
* The process starts with `--patch` for Global's `cordis.patch.yml`, then for a generated layer,
  `paseo-harness.patch.yml`. The layer holds what a profile changes in rows that Global also sets: the
  persona text (as in Global, added to it, or in its place), the Skills folder, and the Skills left
  out. Because a patch replaces a whole `config`, the layer repeats Global's configuration in force,
  read from a process that runs Global and cached until Global changes, and it is written again after
  each change of Global.
* An agent's profile is the provider option `harness_profile`, chosen in the composer with a "Harness
  profile" control beside the mode. It is fixed when the agent is created; afterwards the control only
  shows it.
* The choice is never remembered. Each Paseo project can have a **default profile**, set on the
  Harness profiles tab; a project without one uses `default`. An `agent.create.before` hook fills in
  the project's default for every agent that names none, so the app, the CLI, schedules, and
  `create_agent` agree. The New workspace screen shows the resulting profile before the agent exists.
  In a workspace's draft, Paseo does not tell the plugin the project, so the control shows "Project
  default". A session reports `harness_profile` only when it was named, because Paseo also opens a
  provisional session for a draft and would show the reported value as chosen.
* The `subagent` tool gets a `profile` parameter with the profiles' names and descriptions, and a
  child runs in its parent's profile when it is omitted. While `default` is the only profile, the
  parameter is absent, so the tool stays as it was for users without profiles. The list is the one of
  when the agent started.
* An agent from before this change, or whose profile was deleted, opens in `default`. For a deleted
  profile the timeline says so, by the name the profile had. A deleted profile's folder is removed once
  no session runs in it.
* The settings screen gets a **Harness profiles** tab with Global and each profile. The system prompt
  and the global `AGENTS.md` move there, and the former Plugins tab, which now holds only the settings
  of dsh's built-in tools, is renamed **Built-in tools**.

### Consequences

* Good, because existing settings and agents carry over: Global is the old profile, and `default`
  starts with nothing of its own.
* Good, because plugins, prompts, and environment variables of one profile cannot reach another, as
  each runs in its own dsh process and folder.
* Good, because the same rule decides the profile of every agent, wherever it is created.
* Good, because a change of Global reaches the running agents of every profile through dsh's own file
  watching.
* Bad, because the generated layer repeats configuration of Global, and has to be written again
  whenever Global's changes. A row that Global's `cordis.patch.yml` sets overrides the same row in a
  profile's own file, so a profile cannot change the settings of Global's plugins.
* Bad, because the folder layout relies on how dsh orders patches and resolves packages from
  `profiles/`; a dsh update can change either.
* Bad, because dsh keeps environment variables as plain text here, so the screen has to warn against
  putting keys in them.

### Confirmation

Unit tests cover the names, IDs, and environment variables a profile accepts, the store, the folders'
contents after changes of Global, the generated layer, the project's default, and what the composer's
control shows. End-to-end tests start the real dsh with several profiles and check that each has only
its own plugin, prompt, environment, and Skill, that `subagent` names the profiles and passes the
choice on, that an agent of an earlier release resumes in `default`, that a deleted profile leaves a
notice, and that changes of Global reach the profiles.

## Pros and Cons of the Options

### A dsh profile for each Harness Profile, layered over Global

* Good, because loading, watching, and refusing incompatible plugins stay dsh's work.
* Good, because the settings editors keep writing to the profile they always wrote to.
* Bad, because of the generated layer that dsh's whole-`config` patches require.

### One dsh profile that the Bundle switches for each session

* Good, because there is one folder.
* Bad, because dsh loads plugins for a process, not for a session, and every plugin of every profile
  would be installed and watched in each process.

### A Harness Home for each Harness Profile

* Good, because the profiles would be fully independent.
* Bad, because model providers, keys, Routers, memory, and sessions would be split or copied, and an
  agent could not move to `default` when its profile is deleted.

### One Paseo provider for each Harness Profile

* Good, because Paseo would show and remember the choice itself.
* Bad, because a provider's ID is part of every model ID, agent, and Paseo setting, so renaming or
  deleting a profile would break them, and the model list would be repeated for each profile.

## More Information

ADR 66 covers how dsh plugins and Skills get into Global and the profiles. The names of the tabs in
ADR 23, ADR 25, and ADR 45 predate this decision.
