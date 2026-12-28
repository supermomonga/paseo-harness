---
number: 62
title: Use only provider credentials saved in the settings screen
status: accepted
date: 2026-12-28
links:
- target: 17
  kind: amends
- target: 33
  kind: amends
---

# Use only provider credentials saved in the settings screen

## Context and Problem Statement

dsh's credential store resolves a reference from `$DSH_HOME/.credentials.yaml`, then the
inherited process environment, the invoking directory's `.env`, and `$DSH_HOME/.env`. dsh's pi-ai
adapter also lets a catalog provider's native authentication read provider environment variables
when its profile names no `apiKeyEnv`. ADR 17 and ADR 33 relied on those fallbacks: a provider key
exported in the daemon's environment, or put in a workspace's `.env`, could enable a model provider
or a keyed Web provider without anything being entered on the plugin's settings screen.

The user wants provider settings to be explicit: only providers whose API keys or other settings
were saved on the settings screen should be usable. Environment variables should not silently
activate providers or supply their credentials.

## Decision Drivers

* The plugin's **Models** tab and **Web search and fetch** dialog must be the one place a provider's
  API key is configured.
* A workspace's `.env` or a daemon environment must not change which providers an agent can use.
* Operational environment variables must keep working: Paseo's launch protocol, DeepSeek endpoint
  overrides, proxy policy, SSH detection, and the session-log endpoint opt-in.
* The Provider Plugin must keep using dsh's own credential store and settings service (ADR 10,
  ADR 17), and the Bundle must not fork dsh.

## Considered Options

* A Bundle plugin that replaces dsh's credential store with a file-only implementation
* Stripping provider API keys from the Provider Plugin's child process environment
* Narrowing the Harness Profile's launch environment to operational variables in the Bundle
* Leaving environment fallbacks and hiding them in the screen

## Decision Outcome

Chosen option: "Narrowing the Harness Profile's launch environment to operational variables in the
Bundle", because dsh's credential store and pi-ai's ambient authentication both read the launch
environment snapshot, so one narrowing makes both ignore environment credentials without replacing
dsh's services or depending on a list of provider variable names.

* The Bundle's `paseo-harness-startup` plugin narrows the launch environment snapshot before the
  profile serves any request. Only operational variables remain visible: `PASEO_HARNESS_PROTOCOL`,
  `PASEO_HARNESS_ROLE`, `DEEPSEEK_BASE_URL`, `DEEPSEEK_SEARCH_BASE_URL`,
  `DSH_SESSION_LOG_ALLOW_CUSTOM_ENDPOINTS`, the proxy variables, and `SSH_CONNECTION` / `SSH_TTY`.
  Every other name, including every provider API key reference, resolves to nothing from every
  launch layer (process, project `.env`, and Harness Home `.env`).
* dsh's credential store therefore resolves and describes only references in
  `$DSH_HOME/.credentials.yaml`, which the settings screen writes. Built-in Routes, catalog
  providers, custom APIs, DeepSeek's API key, keyed Web providers, and usage readings all use the
  same store. pi-ai's native authentication also sees no provider environment variables.
* The Models tab shows and lists built-in providers only when their stored key is in the
  credentials file; environment-sourced credentials no longer mark a key as set. The API key field
  asks for a key instead of naming an environment fallback, and adding a catalog provider with
  native API-key authentication requires a typed or already stored key.
* The Web search and fetch dialog no longer says environment variables work; a vendor key is used
  only after it is saved in the dialog.
* Operational variables still reach the features that need them; the launch environment remains
  the source for endpoint overrides and proxy policy.

### Consequences

* Good, because API keys enter the Harness only through the settings screen, and a workspace's
  `.env` or the daemon's environment cannot activate a provider.
* Good, because the rule applies uniformly to model providers, bundled Routes, custom APIs, and
  Web providers without maintaining a list of credential variable names.
* Bad, because keys exported in the daemon's environment or a `.env` file no longer work; users
  who relied on them must enter the keys on the settings screen.
* Bad, because the operational-variable allowlist must follow any new dsh feature that reads the
  launch environment for non-credential configuration.
* Bad, because `process.env` still contains inherited variables for subprocesses and tools; this
  change governs provider authentication, not what shell commands can read.

### Confirmation

Unit tests cover that the narrowing hides credential variables from every launch layer while
keeping operational ones. The end-to-end test stores the DeepSeek key in the Harness Home's
credentials file and passes different provider keys in the environment; it verifies that catalog
providers, built-in Routes, and Web providers treat the environment keys as unconfigured while
sessions use the stored key.

## Pros and Cons of the Options

### A Bundle plugin that replaces dsh's credential store with a file-only implementation

* Good, because it would make the credential store itself file-only.
* Bad, because pi-ai's native authentication would still read environment variables through its
  own auth context.

### Stripping provider API keys from the Provider Plugin's child process environment

* Good, because keys would not reach the dsh process at all.
* Bad, because the list of names is incomplete and project or Harness Home `.env` files would still
  load credentials.

### Narrowing the Harness Profile's launch environment to operational variables in the Bundle

* Good, because it covers dsh's credential store and pi-ai's ambient authentication at once.
* Bad, because it mutates the snapshot dsh's launcher provided and needs an allowlist.

### Leaving environment fallbacks and hiding them in the screen

* Good, because nothing changes for existing users.
* Bad, because it does not meet the request: environment variables would still enable providers.

## More Information

The launch environment snapshot is created by `@deepseek-ai/dsh-app-boot` and provided as
`launchEnvironment`; `@deepseek-ai/dsh-credentials-local`, `@deepseek-ai/dsh-credentials`,
`@deepseek-ai/dsh-llm-pi-ai`, and the Bundle read it through `launchEnvironmentOf(ctx)`. dsh's
provider API key references are listed in `@deepseek-ai/dsh-llm-pi-ai`'s generated provider data
and in each bundled Route's settings.
