---
number: 12
title: Embed the Bundle in the Provider Plugin and write the Harness Profile without pnpm
status: accepted
date: 2026-11-29
links:
- target: 10
  kind: amends
- target: 30
  kind: amendedby
---

# Embed the Bundle in the Provider Plugin and write the Harness Profile without pnpm

## Context and Problem Statement

ADR 10 has the Provider Plugin create the Harness Profile and keep its Bundle at the Provider Plugin's own version. Two facts shape how it can do that:

* Paseo compiles a plugin's server code into one CommonJS bundle and evaluates it with `eval`. The code has no file path of its own, so the plugin cannot find files from its own package, such as the Bundle, at run time.
* `dsh plugin --profile <name> add|install` runs `pnpm` from `PATH`, and dsh does not include pnpm. The Managed Runtime contains only Node.js and dsh (ADR 10, ADR 11).

dsh resolves the peer dependencies of any module inside a profile directory to its own installation. A Bundle copied into the profile's `node_modules`, next to a hand-written `package.json` that lists it in `dsh.profile.bundles`, loads without running pnpm. This was verified with dsh 0.2.2-rc.5 by `--dump-config` and by booting the profile.

How does the Bundle reach the Harness Profile?

## Decision Drivers

* The Bundle in the Harness Profile must always match the Provider Plugin's version.
* Setup should need nothing that the Managed Runtime does not install.
* Developing the plugin from a local folder should work without publishing first.

## Considered Options

* Embed the built Bundle in the Provider Plugin's source, and write it into the profile's `node_modules`
* Download the published Bundle from npm with a pinned hash, and install it with `dsh plugin`
* Find the Bundle in the Provider Plugin's own `node_modules` at run time

## Decision Outcome

Chosen option: "Embed the built Bundle in the Provider Plugin's source, and write it into the profile's `node_modules`", because it keeps the Bundle and the Provider Plugin at the same version by construction and needs neither pnpm nor the network.

* `scripts/embed-bundle.ts` turns the built Bundle (`package.json`, `cordis.patch.yml`, and `dist/*.js`) into `packages/provider/server/generated/bundle-files.ts`. The generated file is committed, and `bun run check` fails when it is out of date.
* Setup writes `profiles/paseo-harness/package.json` with `@deepseek-ai/dsh-base` and the Bundle in `dsh.profile.bundles`, creates `pnpm-workspace.yaml`, `cordis.patch.yml`, and `cordis.yml` only when they are missing, and replaces `node_modules/@supermomonga/paseo-harness-bundle` with the embedded files.
* Setup then runs `dsh --profile paseo-harness --dump-config` and requires the Bundle's rows in the output before marking the profile ready.
* The Bundle is still published to npm for people who build their own profiles.

### Consequences

* Good, because the Harness Profile's Bundle always matches the Provider Plugin.
* Good, because setup needs no pnpm, no registry access for the Bundle, and no file lookup at run time.
* Bad, because the Provider Plugin's source contains a generated copy of the Bundle that must be regenerated after every Bundle change.
* Bad, because the hand-written profile relies on dsh resolving peers inside the profile directory, which is not a documented contract and may change in a dsh release.

### Confirmation

The end-to-end test provisions a Harness Home from the embedded files and runs a session in it against dsh's mock LLM server.

## Pros and Cons of the Options

### Embed the built Bundle in the Provider Plugin's source, and write it into the profile's `node_modules`

* Good, because it is self-contained.
* Bad, because the copy must be kept in sync.

### Download the published Bundle from npm with a pinned hash, and install it with `dsh plugin`

* Good, because it uses dsh's own installer.
* Bad, because it needs pnpm, which the Managed Runtime does not have, and a published release before local development works.

### Find the Bundle in the Provider Plugin's own `node_modules` at run time

* Good, because nothing is duplicated.
* Bad, because Paseo gives the plugin's server code no file path to start from.

## More Information

Related: ADR 10 decides that the Provider Plugin owns the Harness Home; ADR 11 decides how dsh is installed.
