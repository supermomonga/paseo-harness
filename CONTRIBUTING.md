# Developing Paseo Harness

This file is for working on the plugin itself. To use it, see the [README](README.md).

## Repository layout

This repository holds two packages that share one version number:

| Package | What it is |
| --- | --- |
| [`@supermomonga/paseo-harness-provider`](packages/provider) | The Paseo **Provider Plugin**, published on npm. It registers the `paseo-harness` Provider, installs and manages its own Node.js and dsh, and runs one dsh process per Paseo session. Its `server/protocol.ts` defines the messages it exchanges with the Bundle over stdio. |
| [`@supermomonga/paseo-harness-bundle`](packages/bundle) | The dsh **Bundle**. It turns dsh into a Paseo-dedicated harness: it speaks Paseo's provider protocol directly and replaces dsh's in-process subagents with Paseo child agents. It is not published on its own: the Provider Plugin carries a built copy (ADR 12). |

The design is recorded in [`docs/adr`](docs/adr) and the vocabulary in [`CONTEXT.md`](CONTEXT.md).

## How it works

- Paseo talks to the Provider Plugin through its provider protocol. For every session, the Provider Plugin starts `dsh --profile paseo-harness-<id>` with its own Node.js and its own `DSH_HOME` (the **Harness Home**), and relays messages over stdio (ADR 2, ADR 10).
- A **Harness Profile** is a dsh profile of its own. Before a session, the Provider Plugin brings its folder in line with **Global**, the dsh profile `paseo-harness` that holds the shared settings and plugins: the bundle list, the links to Global's packages, and a generated patch with the profile's system prompt and Skills. The agent's provider option `harness_profile` names the profile, and an `agent.create.before` hook fills in the project's default (ADR 65). The code is in `packages/provider/server/profiles`.
- dsh plugins are installed, configured, and removed by dsh's own plugin manager, in a settings process that runs the profile with the pinned pnpm. Skills are installed with the pinned `skills` CLI into one store and linked into Global and the profiles (ADR 66).
- The Bundle maps dsh onto Paseo: token-by-token text and reasoning, typed tool cards (shell, read, edit, write, search, fetch, subagent, plan), todos, usage, turn metrics, approvals, questions, plan review, slash commands for dsh skills and commands, images, and structured output.
- Paseo's MCP servers (including tools from other Paseo plugins, such as mail or canvas) are connected to every session (ADR 3).
- dsh's `subagent`, `send_message`, `interrupt_agent`, `list_agents`, and `wait_agent` keep their names and parameters, but each subagent is a **Paseo child agent** on the `paseo-harness` Provider, visible in Paseo. `subagent` also takes a `mode`. Children are archived with their parent (ADR 4, ADR 6, ADR 9). Children on other Providers are created with Paseo's own agent tools.
- dsh's goal, background jobs, and trajectory appear in the plugin's own composer pills and panels, and "Rewind to this message" forks the dsh session (ADR 14, ADR 15).
- Auto memory is a shared file store under the Harness Home's `memory/` directory. Root agents get the memory prompt sections, `memory_read`, `memory_save`, and `memory_delete` tools, and logged edit-operation extraction with a range cursor after completed turns; the Provider Plugin serves the `/memory` panel over its RPCs (ADR 40, ADR 53).
- Model Routers are a dsh LLM adapter for the provider route `router`, in the Bundle's `router` entry point: each request goes to the first of a Router's Routes that can serve it, under that Route's own retry policy. Sessions report the Routes they rest to the Provider Plugin, which sends every session what all of them learned, with the latest usage readings. The rules both sides apply are in `packages/provider/shared/router-rules.ts` (ADR 35).
- The Managed Runtime installs dsh with `npm ci` from the lockfile in [`packages/provider/runtime/dsh`](packages/provider/runtime/dsh) (ADR 29), and npm runs only the install scripts that its manifest approves (ADR 31). pnpm and `skills` come from a second lockfile, in [`packages/provider/runtime/tools`](packages/provider/runtime/tools) (ADR 66). The plugin refreshes the Harness Profile from its embedded Bundle before the next session when the Bundle changes (ADR 30).
- The profile refuses to start outside Paseo.

## Development

Tools come from [`mise.toml`](mise.toml) (Bun 1.3.13, Node.js 24.22.3, and dsh 0.4.0-rc.2). CI, Version Bump, and Release pin the same Bun, since another Bun builds a Bundle that differs from the committed copy; change it in all four places together.

```sh
bun install
bun run build      # the Bundle, then the files embedded into the Provider Plugin
bun run check      # build, embed checks, typecheck, unit and end-to-end tests
bun run lock:dsh   # re-resolve the Managed Runtime's dsh lock after changing the pinned dsh
bun run lock:tools # the same for its pnpm and skills
```

The end-to-end tests start the real dsh with the embedded Bundle in a throwaway Harness Home, against dsh's mock LLM server. The tests of Harness Profiles also run the real pnpm and `skills`, from the Bundle's development dependencies, and use only local folders and repositories. After changing the Bundle, run `bun run build` and commit the generated files; the Provider Plugin carries a generated copy of it (ADR 12), and CI fails when the committed copy is out of date. To try the plugin in a local Paseo, install `packages/provider` by path and reload it after each change.

To change the pinned dsh, edit `MANAGED_DSH_VERSION` in `packages/provider/server/runtime/pins.ts`, run `bun run lock:dsh`, and review the new lock. `lock:dsh` asks the npm registry for package metadata only; it installs nothing and runs no scripts. It then approves, in the manifest's `allowScripts`, the install scripts of the packages that `INSTALL_SCRIPTS` in [`scripts/embed-dsh-lock.ts`](scripts/embed-dsh-lock.ts) allows, at their new versions. When the new lock adds a dependency with install scripts, `lock:dsh` fails: read that dependency's scripts, add it to `INSTALL_SCRIPTS` as `true` (run) or `false` (skip), and run `lock:dsh` again.

To change the pinned pnpm or `skills`, edit `MANAGED_TOOLS` in the same file and the matching development dependencies in `packages/bundle/package.json`, then run `bun install` and `bun run lock:tools`. A test fails while the two differ. The lock may not add a package with install scripts.

## Tracking upstream releases

Two scheduled workflows open a GitHub issue when an upstream release needs support work (ADR 43). **dsh Release Check** runs `bun run check:dsh-releases`, comparing `MANAGED_DSH_VERSION` with the `latest` dist-tag of `@deepseek-ai/dsh` and attaching the matching GitHub release notes. **Paseo Release Check** runs `bun run check:paseo-releases`, comparing the `@getpaseo/plugin` version in `packages/provider/package.json` with the stable releases in [Paseo's changelog](https://paseo.sh/changelog). Each workflow also has a manual run button. New issues carry the product label `upstream:dsh` or `upstream:paseo`. These labels are repository settings rather than files, so create them with `gh label create` if they are missing.

Both checks can be run locally without GitHub access:

```sh
bun run check:dsh-releases -- --dry-run
bun run check:paseo-releases -- --dry-run
```

Issues are deduplicated by title and by a hidden version marker across open and closed issues, so rerunning a check or closing an issue does not reopen or recreate it. Without `--dry-run`, the script needs `GH_TOKEN` and `GITHUB_REPOSITORY`.

The follow-up planning schedules use `bun run list:undecided-paseo-issues` and `bun run list:undecided-dsh-issues` to list open issues with the matching `upstream:paseo` or `upstream:dsh` label that were created by `app/github-actions` and still have no comment from the authenticated user. Each output line is `#<number>\t<title>\t<url>`. The scripts use the `gh` CLI's current login, so an issue leaves the list once a plan comment is posted.

## Releasing

The Provider Plugin is published on npm as `@supermomonga/paseo-harness-provider`. Once [Paseo's plugin registry](https://paseo.sh/plugins) lists it, the registry opens an update pull request for each npm release.

Run the **Version Bump** workflow from `main`, with `patch`, `minor`, `major`, or an explicit version. It sets the version of both packages, rebuilds the embedded Bundle, and opens a `release/v<version>` pull request. Merge it once CI passes, and the **Release** workflow tags the version, publishes the Provider Plugin to npm with trusted publishing, and creates a GitHub release.

> [!IMPORTANT]
> The Release workflow publishes only when the version in `packages/provider/package.json` changes. Don't change the version outside the Version Bump pull request.

<details>
<summary>First release to npm</summary>

npm trusted publishing can only be set up for a package that already exists on npm. For the first release only, run these commands in order on your own machine. npm two-factor authentication uses a passkey, so you approve each one in the browser.

```bash
cd packages/provider
npm publish
npx -y npm@^11.10.0 trust github @supermomonga/paseo-harness-provider --file release.yml --repo supermomonga/paseo-harness --allow-publish -y
```

`npm trust` needs npm 11.10 or later, newer than the npm of the Node.js 24 that mise may have installed; `npx` runs a newer npm for that command only. It also needs the package to exist on npm, so run it after `npm publish` succeeds.

The Version Bump workflow opens its pull request as a GitHub App, so that CI runs on it. Set the App's client ID as the repository variable `RELEASE_APP_CLIENT_ID` and its private key as the secret `RELEASE_APP_PRIVATE_KEY`; the App needs read and write access to contents and pull requests.

Then submit the package with the [registry's submission form](https://github.com/getpaseo/plugins/issues/new?template=submit-plugin.yml). Later releases only need the Version Bump pull request.

</details>
