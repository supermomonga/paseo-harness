---
number: 5
title: Let the Provider Plugin provision the paseo-harness profile
status: superseded
date: 2026-11-29
links:
- target: 10
  kind: supersededby
- target: 30
  kind: amendedby
- target: 65
  kind: amendedby
---

# Let the Provider Plugin provision the paseo-harness profile

## Context and Problem Statement

The Provider Plugin launches `dsh --profile paseo-harness` (ADR 2), so `$DSH_HOME/profiles/paseo-harness` must exist and contain the Bundle. dsh does not let a third-party package ship a profile template:

* `--from-default-profile` accepts only the five templates shipped with dsh (`web`, `headless`, `sdk`, `sdk-minimal`, `acp`), and it recreates the profile, dropping its dependencies and the user's patches.
* A profile created by `dsh plugin` contains only `@deepseek-ai/dsh-base`.

The Bundle and the Provider Plugin speak a shared protocol (ADR 2), so a Bundle and a Provider Plugin from different releases may not work together.

Paseo's provider registration offers `status()` and `installation { inspect, checkForUpdates, update }`, which Paseo surfaces as install and update actions in its UI.

Who creates and updates the profile, and how is the Bundle version kept in step with the Provider Plugin?

## Decision Drivers

* Installing the Provider Plugin in Paseo should be enough to get a working Provider.
* The Bundle and the Provider Plugin must not drift apart in version.
* The user's own patches in the profile must survive updates.

## Considered Options

* The Provider Plugin's installation hooks create and update the profile
* A setup CLI shipped by this repository and run through `npx`
* Manual setup by following the README

## Decision Outcome

Chosen option: "The Provider Plugin's installation hooks create and update the profile", because it makes the Provider usable from Paseo alone and lets the Provider Plugin enforce the Bundle version.

* The Provider Plugin's installation hooks create `$DSH_HOME/profiles/paseo-harness` if it is missing, and install or update the Bundle in it.
* The installed Bundle version always equals the Provider Plugin's own version. The repository is a monorepo that releases the Bundle, the Provider Plugin, and their shared protocol package under one version number.
* Updates leave the user's `cordis.patch.yml` in the profile untouched, so the hooks never recreate an existing profile with `--from-default-profile`.
* The Bundle declares a narrow range of supported dsh versions, starting from the latest release candidate or stable release.

### Consequences

* Good, because a user only installs the Provider Plugin, and Paseo shows when the profile is missing or out of date.
* Good, because version skew between the Bundle and the Provider Plugin cannot happen through normal use.
* Bad, because a Paseo plugin writes into dsh's home directory, which a user may not expect.
* Bad, because installation runs dsh's package manager and needs network access.
* Bad, because the hooks must build the profile's contents themselves after the first creation, without the help of `--from-default-profile`.

### Confirmation

During implementation, verify that installing and updating from Paseo produces a profile whose Bundle version matches the Provider Plugin, and that a user patch in the profile survives an update.

## Pros and Cons of the Options

### The Provider Plugin's installation hooks create and update the profile

* Good, because setup and updates happen from Paseo.
* Good, because the Provider Plugin controls the Bundle version.
* Bad, because the Provider Plugin needs write access to `$DSH_HOME`.

### A setup CLI shipped by this repository and run through `npx`

* Good, because the profile is changed only when the user runs a command.
* Bad, because the user must remember to rerun it after each Provider Plugin update, so versions can drift.

### Manual setup by following the README

* Good, because nothing is automated.
* Bad, because every user repeats several dsh commands, and versions drift easily.

## More Information

Facts come from dsh 0.2.2-rc.1 and the locally installed Paseo 0.17.3. Related: ADR 2 defines the protocol that couples the Bundle and the Provider Plugin.
