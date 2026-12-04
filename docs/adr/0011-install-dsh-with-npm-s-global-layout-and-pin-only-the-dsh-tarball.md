---
number: 11
title: Install dsh with npm's global layout and pin only the dsh tarball
status: accepted
date: 2026-11-29
links:
- target: 10
  kind: amends
- target: 29
  kind: amendedby
---

# Install dsh with npm's global layout and pin only the dsh tarball

## Context and Problem Statement

ADR 10 has the Provider Plugin install a pinned dsh and verify each download against a checksum pinned in the plugin. The obvious way to pin dsh and every package below it is a lockfile installed with `npm ci`. With dsh 0.2.2-rc.5 and npm 11 (Node.js 24), that does not work:

* `npm install --package-lock-only` and a plain local `npm install` fail inside npm's resolver (`Cannot read properties of null (reading 'matches')`).
* `--install-strategy=shallow` fails with an `ERESOLVE` conflict, and adding `--legacy-peer-deps` fails with another resolver error (`isDescendantOf`).
* mise's default npm backend (aube) also fails, with a peer-context resolution that does not converge.

A global install, `npm install --global --prefix <dir> @deepseek-ai/dsh@0.2.2-rc.5`, succeeds (673 packages, about 1.3 GB). This is also how mise's npm backend installs dsh when it uses npm. Four dependencies have install scripts: protobufjs, `@deepseek-ai/dsh-subprocess-local`, koffi, and node-pty, which select prebuilt native binaries and make a spawn helper executable.

How should the Managed Runtime install dsh, and what exactly is pinned?

## Decision Drivers

* The install must succeed with the dsh release the plugin pins.
* The dsh package the plugin pins must be exactly the one installed.
* dsh's native dependencies must work after the install.

## Considered Options

* Download the dsh tarball, check it against a pinned integrity hash, and install it with npm's global layout
* Install from a lockfile with `npm ci`
* Install with a package manager other than npm, such as pnpm or bun

## Decision Outcome

Chosen option: "Download the dsh tarball, check it against a pinned integrity hash, and install it with npm's global layout", because it is the only option that installs dsh 0.2.2-rc.5 with the npm that the Managed Runtime's Node.js already includes.

* The Provider Plugin downloads `@deepseek-ai/dsh-0.2.2-rc.5.tgz` from the npm registry and compares it with the pinned `sha512` integrity hash before installing it.
* It runs the Managed Runtime's npm as `npm install --global --prefix <runtime>/dsh-<version> <tarball>`, with install scripts enabled and the managed Node.js first on `PATH`.
* npm resolves dsh's dependencies from the ranges dsh declares and checks each tarball against the registry's integrity hash.

### Consequences

* Good, because the install succeeds and uses only what the Managed Runtime already has.
* Good, because the dsh package itself cannot differ from the pinned one.
* Bad, because the versions of dsh's third-party dependencies can differ between installs made at different times, within the ranges dsh declares. This amends ADR 10, which said that every download is verified against a checksum pinned in the plugin.
* Bad, because install scripts from dsh's dependency tree run on the daemon machine, as they do for any `npm install --global` of dsh.
* Bad, because an install takes about 1.3 GB of disk.

### Confirmation

The installer refuses a tarball whose hash differs from the pin and checks that the installed `dsh --version` reports the pinned version. Revisit this decision when a dsh release installs cleanly from a lockfile.

## Pros and Cons of the Options

### Download the dsh tarball, check it against a pinned integrity hash, and install it with npm's global layout

* Good, because it works today with the bundled npm.
* Bad, because only the top-level package is pinned.

### Install from a lockfile with `npm ci`

* Good, because every package would be pinned.
* Bad, because npm cannot produce or install a lockfile for this dsh release.

### Install with a package manager other than npm, such as pnpm or bun

* Good, because they may resolve the tree where npm fails.
* Bad, because the Managed Runtime would have to download and pin another tool, and mise's aube backend already fails on the same tree.

## More Information

Amends ADR 10.
