---
number: 29
title: Install the Managed Runtime's dsh from a lockfile shipped with the plugin
status: accepted
date: 2026-12-04
links:
- target: 11
  kind: amends
- target: 31
  kind: amendedby
- target: 66
  kind: amendedby
---

# Install the Managed Runtime's dsh from a lockfile shipped with the plugin

## Context and Problem Statement

ADR 11 installs dsh with `npm install --global` from the pinned dsh tarball, and lets npm resolve dsh's dependencies from the ranges dsh declares. Two installs of the same plugin release can therefore get different packages.

The plugin is to be listed in Paseo's plugin registry (ADR 30). Its review policy requires every dependency installation to use a lockfile that fixes the dependency tree, with resolved sources and integrity, and treats an installation without one as a packaging blocker. Setup's dsh install is such an installation.

ADR 11 chose the global install because npm 11 could not resolve dsh 0.2.2-rc.5 into a lockfile. That no longer holds: npm 11.19 (Node.js 24.22.3, the Managed Runtime's) and npm 10.9 both resolve it, to the same 750 packages.

How should setup install dsh?

## Decision Drivers

* Every installed package is fixed by the plugin release, and a reviewer can read the lock.
* dsh's native dependencies still work after the install.
* The install uses only the Managed Runtime's Node.js and npm.

## Considered Options

* Ship a manifest and lockfile for dsh, and install them with `npm ci`
* Keep the global install of the pinned tarball

## Decision Outcome

Chosen option: "Ship a manifest and lockfile for dsh, and install them with `npm ci`", because it fixes the whole tree, as the registry requires.

* `packages/provider/runtime/dsh` holds a `package.json` that depends on exactly the pinned dsh, and its `package-lock.json`. `scripts/embed-dsh-lock.ts` embeds both into `server/generated/dsh-runtime-files.ts`, since the plugin cannot read its own files at run time (ADR 12), with the lock's SHA-256 and package count. `bun run check` fails when the embedded copy, the lock, and the pin in `pins.ts` disagree, or when a locked package lacks a registry source or integrity.
* Setup writes the two files into a staging directory and runs the Managed Runtime's `npm ci --omit=dev` there. npm downloads each package from its locked URL and checks its integrity. Install scripts stay enabled: four dependencies (node-pty, koffi, protobufjs, `@deepseek-ai/dsh-subprocess-local`) pick or build native binaries in them. dsh then lives at `<runtime>/dsh-<version>/node_modules/@deepseek-ai/dsh` on every platform.
* The runtime's marker records the lock's SHA-256, so a release with another lock reports the runtime as needing an update; Paseo's provider page then offers **Update**. The dsh tarball is no longer downloaded separately: the lock pins its integrity.
* `bun run lock:dsh` resolves the lock afresh with npm 11 or later, from registry metadata only, without installing anything or running scripts. npm 11 records each native package's libc, so `npm ci` installs only the build for the host.
* CI installs dsh from the same lock and runs the end-to-end tests against it.

### Consequences

* Good, because each plugin release installs the same packages everywhere, and the lock can be reviewed.
* Good, because native packages for another libc are no longer installed (678 packages on Linux glibc instead of 681).
* Bad, because a runtime installed by an earlier release must be installed again once, with **Update**.
* Bad, because the plugin carries the 450 KB lock twice: as the file and embedded.

### Confirmation

A runtime installed through `ManagedRuntimeInstaller` into a temporary data directory ran `npm ci` (678 packages), passed dsh's version check and the profile check, and the Bundle's 51 unit and end-to-end tests passed against that dsh. A marker from the former global install made sessions report that the runtime needs an update.

## Pros and Cons of the Options

### Lockfile and `npm ci`

* Good, because the whole tree is pinned and verified.
* Bad, because changing the pinned dsh needs a new lock.

### Global install of the pinned tarball

* Good, because nothing beyond one hash needs maintaining.
* Bad, because dependencies can differ between installs, and the registry review rejects it.

## More Information

Amends ADR 11. The registry's review policy is `REVIEW.md` in `getpaseo/plugins`.
