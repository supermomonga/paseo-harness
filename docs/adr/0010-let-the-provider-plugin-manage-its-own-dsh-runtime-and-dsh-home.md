---
number: 10
title: Let the Provider Plugin manage its own dsh runtime and DSH_HOME
status: accepted
date: 2026-11-29
links:
- target: 5
  kind: supersedes
- target: 11
  kind: amendedby
- target: 12
  kind: amendedby
- target: 17
  kind: amendedby
- target: 66
  kind: amendedby
---

# Let the Provider Plugin manage its own dsh runtime and DSH_HOME

## Context and Problem Statement

ADR 5 had the Provider Plugin create the Harness Profile inside the user's own `$DSH_HOME` (normally `~/.dsh`) and run whatever dsh the user had installed. Three problems surfaced on the development machine:

* The installed dsh does not match the target. ADR 5 targets the latest release candidate or stable release, which is `0.2.2-rc.5` (npm's `latest` tag). mise's global `latest` installed `0.2.3-alpha.3` instead.
* The Node.js version does not meet dsh's requirement. The Paseo 0.18.1 daemon runs on Node.js 22.20.0, which is also the `node` its environment resolves. dsh declares `node >=24.9.0`.
* `$DSH_HOME/cordis.patch.yml` applies to every profile. The user's copy disables `llm-deepseek` for all profiles, so it would also change the Harness Profile.

ADR 5 also accepted that a Paseo plugin writes into the user's dsh home. paseo-plugin-zcode-provider, a Paseo provider plugin by the same author, avoids similar problems by installing a pinned runtime that it manages itself.

Where should the dsh that runs the Harness Profile come from, and which `DSH_HOME` should it use?

## Decision Drivers

* The dsh version and the Node.js version that run the Harness Profile must not depend on the user's or the daemon's environment.
* Nothing in the user's own dsh setup should change the Harness Profile.
* The Provider Plugin should not write into the user's dsh home.
* Setup and updates should still happen from Paseo (ADR 5).

## Considered Options

* The Provider Plugin manages its own runtime (Node.js and dsh) and its own `DSH_HOME`
* The Provider Plugin manages its own runtime, but shares the user's `~/.dsh`
* The user's dsh and `~/.dsh` (ADR 5)

## Decision Outcome

Chosen option: "The Provider Plugin manages its own runtime (Node.js and dsh) and its own `DSH_HOME`", because it is the only option that makes the Harness Profile independent of both the user's dsh setup and the daemon's Node.js.

* **Managed Runtime.**
  * The Provider Plugin installs a pinned Node.js and a pinned dsh (now `0.2.2-rc.5`) into the daemon user's data directory. Each download is verified against a checksum pinned in the Provider Plugin.
  * It does not change `PATH` or any other installation.
  * Installation and updates run from the Provider Plugin's settings screen and from Paseo's provider page, through the provider installation hooks. Both share one setup path.
  * Environment variables in the daemon's environment can replace the Managed Runtime with the user's own dsh and Node.js.
* **Harness Home.**
  * The Provider Plugin owns a separate `DSH_HOME` and launches dsh with it.
  * The Harness Profile, Routes, API keys, and sessions live there.
  * The user's `~/.dsh` is neither read nor written.
* **Settings.**
  * Routes and API keys are registered in the Provider Plugin's settings screen and written to the Harness Home through dsh's own settings mechanism.
  * The DeepSeek balance shown in Paseo's usage display reads its key from these settings.
* **Versions.** The Managed Runtime's dsh, the Bundle, and the Provider Plugin are pinned together. A Provider Plugin release can pin a new dsh, and the Provider then reports itself as needing an update until the new runtime is installed.

### Consequences

* Good, because the Harness Profile always runs on the dsh and Node.js versions it was released with.
* Good, because the user's dsh setup, including global patches, cannot affect the Harness Profile, and the Provider Plugin no longer writes into `~/.dsh`.
* Good, because Paseo's sessions do not mix with the user's own dsh sessions.
* Bad, because Routes and API keys are configured separately from the user's own dsh, and the Provider Plugin needs a settings screen for them.
* Bad, because skills that dsh finds only through the user's `DSH_HOME` are not available to the Harness Profile. Where dsh looks for skills still has to be checked.
* Bad, because the Provider Plugin downloads and maintains a Node.js runtime and a dsh installation, and must pin new checksums for each update.

### Confirmation

During implementation, verify that installation from Paseo produces a runtime with the pinned dsh and Node.js, that a session runs with the Harness Home as `DSH_HOME`, and that a patch in the user's `~/.dsh/cordis.patch.yml` does not change the Harness Profile.

## Pros and Cons of the Options

### The Provider Plugin manages its own runtime (Node.js and dsh) and its own `DSH_HOME`

* Good, because versions and settings are fully under the Provider Plugin's control.
* Bad, because the user configures Routes and API keys twice if they also use dsh directly.

### The Provider Plugin manages its own runtime, but shares the user's `~/.dsh`

* Good, because Routes and API keys are shared with the user's own dsh.
* Bad, because global patches in `~/.dsh` still change the Harness Profile, and the Provider Plugin still writes into `~/.dsh`.

### The user's dsh and `~/.dsh` (ADR 5)

* Good, because nothing extra is downloaded.
* Bad, because the dsh version, the Node.js version, and global patches all come from the user's environment.

## More Information

Supersedes ADR 5. The pattern follows paseo-plugin-zcode-provider's managed runtime. Facts come from the local Paseo 0.18.1 daemon status, the dsh `package.json` (`engines.node`), and npm's dist-tags for `@deepseek-ai/dsh`.
