---
number: 30
title: Publish the Provider Plugin on npm and list it in Paseo's plugin registry
status: accepted
date: 2026-12-04
links:
- target: 5
  kind: amends
- target: 12
  kind: amends
---

# Publish the Provider Plugin on npm and list it in Paseo's plugin registry

## Context and Problem Statement

Until now the plugin was installed from a local checkout. The user wants it listed in Paseo's plugin registry, where users install a reviewed npm release or Git commit. A listing needs the manifest's name, description, icon, media, and translations, an `OVERVIEW.md` that explains setup, downloads, and data flows without install commands, screenshots without private details, and locked installations (ADR 29).

The repository had three packages: the Provider Plugin, the Bundle, and a protocol package that both import. The Bundle is embedded in the Provider Plugin (ADR 12), but the protocol package was a workspace dependency that npm users would not get. Each Harness Profile was also refreshed only by running setup again, and compared only the Bundle's version, so a rebuilt Bundle of the same version was never written.

How should the plugin be packaged, released, and kept up to date for users?

## Decision Drivers

* A user who installs the npm package gets everything the plugin imports.
* Releases are repeatable and need no tokens in the repository.
* A plugin update must not leave sessions on an older Bundle, or ask for setup when nothing needs downloading.

## Considered Options

* Publish only the Provider Plugin on npm, with the protocol inside it
* Publish the protocol package too
* List the Git repository instead of npm

## Decision Outcome

Chosen option: "Publish only the Provider Plugin on npm, with the protocol inside it", as the user chose, because it leaves one artifact to review and one to update.

* The protocol moves to `packages/provider/server/protocol.ts`. The Bundle imports it by relative path, and its build inlines it. The protocol package is removed, and the Bundle is marked private.
* `@supermomonga/paseo-harness-provider` is published publicly. It has no runtime dependencies: everything it imports at run time is provided by Paseo, so it needs no shrinkwrap. It ships the manifest, the entries, `client/`, `server/`, `shared/`, `runtime/` (the dsh lock), `assets/` (the icon and five WebP screenshots), `OVERVIEW.md`, and `OVERVIEW.zh-CN.md`, with a Simplified Chinese name and description in the manifest.
* Releases follow paseo-heartbeats: the **Version Bump** workflow sets the version of both packages, rebuilds the embedded Bundle, and opens a pull request as a GitHub App; merging it makes the **Release** workflow tag the version, check the embedded files, publish with npm trusted publishing, and create a GitHub release. CI builds with a pinned Bun and fails when the committed generated files differ from a fresh build, since npm publishes the committed ones.
* The embedded Bundle carries a digest of its files. The profile marker records it, and the profile counts as outdated when it differs. Before a session or admin process starts, an outdated or missing profile is written again from the plugin's copy, one at a time per process, with dsh's check (ADR 12). Nothing is downloaded; the user's `cordis.patch.yml` is kept. Runtime downloads still happen only from **Install** or **Update**.

### Consequences

* Good, because the npm package is complete, and a registry update reaches sessions without manual setup.
* Good, because the overview states every download, install script, and data flow a reviewer and a user need.
* Bad, because the first npm release and trusted publishing must be set up by hand, with a passkey, and the release App configured.
* Bad, because a Bun upgrade can change the built Bundle, which CI then reports until the pin and the committed files are updated.

### Confirmation

`bun run check` passed after the move. A profile marked with another Bundle digest was refreshed by two concurrent session starts, once, and became ready. `npm pack --dry-run --ignore-scripts` lists the manifest, entries, overviews, assets, and lock, and no tests.

## Pros and Cons of the Options

### Only the Provider Plugin, with the protocol inside

* Good, because users install one self-contained package.
* Bad, because the protocol is no longer a separate package for other consumers, which there are none of.

### Publish the protocol package too

* Good, because the packages stay as they were.
* Bad, because the plugin would need a runtime dependency and a shrinkwrap, and two packages must be released together.

### List the Git repository

* Good, because no npm account is needed.
* Bad, because every update must be submitted by hand, and the plugin sits in a subdirectory of a monorepo with build output that must be committed anyway.

## More Information

Amends ADR 5 (the shared protocol package) and ADR 12 (when the profile is written). The registry's rules are `PROTOCOL.md` and `REVIEW.md` in `getpaseo/plugins`, and Paseo's publishing guide.
