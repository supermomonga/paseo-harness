---
number: 31
title: Approve the install scripts of dsh's dependencies by version in the runtime manifest
status: accepted
date: 2026-12-14
links:
- target: 29
  kind: amends
---

# Approve the install scripts of dsh's dependencies by version in the runtime manifest

## Context and Problem Statement

ADR 29 installs the Managed Runtime's dsh with `npm ci` and expects npm to run the install scripts of four dependencies. Node.js 24.22.3, the Managed Runtime's, ships npm 11.19.1, which blocks the install scripts of dependencies by default: `npm ci` runs them only for packages that the project's `package.json` approves in `allowScripts`, and lists the skipped ones at the end. Setup approved none, so it ran none of them.

The four scripts, as locked for dsh 0.3.0-rc.2:

* node-pty checks that a prebuilt binary exists for the platform and runs `node-gyp rebuild` when none does; its postinstall cleans `build/Release` and, on Windows, copies the ConPTY DLL there for a source build.
* koffi checks that the prebuilt binary from its optional `@koromix/koffi-<platform>` package loads, and builds from source with CMake when it does not.
* `@deepseek-ai/dsh-subprocess-local` restores the executable bit of node-pty's `spawn-helper`.
* protobufjs warns when a dependent declares it with another version scheme.

Without them, dsh 0.3.0-rc.2 still passed the end-to-end tests on Linux x64: the prebuilt binaries load, and npm kept the executable bit of the helpers in node-pty's tarball. Other platforms were not tried.

How should setup treat these scripts?

## Decision Drivers

* dsh is installed the way its dependencies' authors expect, on every platform the plugin supports.
* A reviewer can see in the shipped files exactly which install scripts run, and a dsh update cannot add one that runs unreviewed.
* The install uses only the Managed Runtime's Node.js and npm.

## Considered Options

* Approve the four scripts by exact version in the manifest's `allowScripts`
* Leave the scripts blocked and rely on the prebuilt binaries

## Decision Outcome

Chosen option: "Approve the four scripts by exact version in the manifest's `allowScripts`", because it restores the install ADR 29 intended and records each approval where the registry's reviewers read the lock.

* `packages/provider/runtime/dsh/package.json` approves each script at its locked version, such as `"node-pty@1.2.0-beta.15": true`. npm runs no other dependency's install scripts.
* `scripts/embed-dsh-lock.ts` keeps `INSTALL_SCRIPTS`, the reviewed decision for each package name: `true` approves it at the locked version, `false` denies it. `bun run lock:dsh` writes `allowScripts` from the new lock. The script, and so `bun run check` and the release workflow, fails when the lock has a package with install scripts that `INSTALL_SCRIPTS` does not name, or when `allowScripts` does not match the lock.
* The embedded checksum now covers the manifest as well as the lock (`DSH_RUNTIME_CHECKSUM`), so changing an approval also makes an installed runtime report that it needs an update.

### Consequences

* Good, because the four scripts run again, and npm reports no unreviewed install scripts.
* Good, because a dsh update that adds a script, or moves one to a new version, needs a reviewed entry before the lock can be embedded.
* Bad, because the scripts of four packages run on the daemon's machine, as under ADR 11 and ADR 29.
* Bad, because where a prebuilt binary does not load, node-pty and koffi build from source, which needs a compiler toolchain; without one, setup fails, where blocked scripts would have let it finish and fail later.

### Confirmation

`ManagedRuntimeInstaller`, run into a temporary data directory, installed dsh 0.3.0-rc.2 with `npm ci` (665 packages on Linux x64 glibc). All four scripts ran and found their prebuilt binaries, so nothing was compiled, and `npm install-scripts ls` reported no unreviewed scripts. The runtime takes about 1.1 GB. `bun run check`, including the Bundle's 18 end-to-end tests, passed against that runtime. Removing an approval, or a name from `INSTALL_SCRIPTS`, made `bun scripts/embed-dsh-lock.ts --check` fail.

## Pros and Cons of the Options

### Approve by exact version in `allowScripts`

* Good, because the approvals ship with the lock and name exact versions.
* Good, because the install-time checks and fallbacks the packages' authors wrote still run.
* Bad, because every dsh update that changes these packages needs its approvals rewritten, which `lock:dsh` does.

### Leave the scripts blocked

* Good, because no dependency code runs during the install.
* Bad, because node-pty's and koffi's fallback builds, and the executable-bit fix, never run; a platform where they matter fails only when dsh starts a terminal or loads koffi.
* Bad, because the manifest does not say which scripts were skipped, so `npm ci` reports them as unreviewed on every install.

## More Information

Amends ADR 29. npm 11.19.1 documents the policy in `npm help install-scripts`; it refuses `--allow-scripts` on the command line of a project install such as `npm ci`, so the approvals belong in the manifest.
