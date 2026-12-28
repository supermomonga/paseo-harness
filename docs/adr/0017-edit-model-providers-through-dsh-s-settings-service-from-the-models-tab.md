---
number: 17
title: Edit model providers through dsh's settings service from the Models tab
status: accepted
date: 2026-11-29
links:
- target: 10
  kind: amends
- target: 18
  kind: amendedby
- target: 21
  kind: amendedby
- target: 26
  kind: amendedby
- target: 62
  kind: amendedby
---

# Edit model providers through dsh's settings service from the Models tab

## Context and Problem Statement

ADR 10 put Routes and API keys on the Provider Plugin's settings screen, written to the Harness Home through dsh's own settings mechanism. The first Models tab only stored the DeepSeek key; every other provider had to be written by hand into `profiles/paseo-harness/cordis.patch.yml`, and the README promised that the plugin never changes that file.

dsh 0.2.2-rc.5's Web app has a Models page (`@deepseek-ai/dsh-client-ui-settings-models`) that lists every configurable provider, stores keys, adds catalog providers and custom APIs, edits endpoints, model lists, reasoning levels, and retry policies, and fetches a provider's models. It is built on dsh services: the configurable-provider directory (`ctx.llm`), the settings service (`ctx.settings`, which validates a write against the plugin's schema and persists it into the active profile's `cordis.patch.yml` through dsh's config editor, keeping comments), the credential store (`ctx.credentials`), and model discovery (`ctx.llm.discoverModels`).

The plugin's settings screen is React Native: it cannot use dsh's Web components or the schemastery schemas they read, and each request runs in a short-lived dsh `admin` process. dsh's settings revisions are counted per process, so they cannot detect a concurrent change across processes.

How should the Models tab edit providers?

## Decision Drivers

* Behave like dsh Web's Models page, which users of dsh already know.
* Let dsh validate and persist every change; never write dsh's files from the plugin.
* Keep API keys out of the screen, Paseo, and the plugin server.
* Refuse a save from a screen that read the settings before someone else changed them.

## Considered Options

* Reimplement dsh Web's Models page on dsh's settings service, with the schema read inside dsh
* Write `cordis.patch.yml` from the plugin
* Keep a separate plugin-owned patch layer for providers

## Decision Outcome

Chosen option: "Reimplement dsh Web's Models page on dsh's settings service, with the schema read inside dsh", because it is the only option where dsh validates and persists the change exactly as its own Web app does.

* The Bundle's `admin` role answers three actions. `models.snapshot` joins the configurable-provider directory with the settings forms (resolved, user, and base layers at each provider's path, secrets redacted) and credential descriptions, and reads from the schema what the client needs: protocol choices, reasoning levels, and each retry-policy mode's fields. `models.apply` runs a save's steps in order (`credential.unset`, `settings` path operations, `credential.set`) and stops at the first failure, reporting how many steps completed. `models.discover` asks an endpoint, or the adapter for a route it knows, which models it serves.
* A namespace's `version` is a fingerprint of its stored user section. A save sends the version its screen read, and the Bundle refuses a settings step when the fingerprint changed, as dsh Web refuses a stale revision. Deleting a provider is unfenced, as in dsh Web.
* The client mirrors dsh Web's rules (`shared/models-logic.ts`): edits become leaf-level `set`/`unset` operations against the stored user section, `apiKeyEnv` is written as `<ROUTE>_API_KEY` only when a key is stored and nothing names a reference, a staged key removal on a catalog route restores native authentication, and model, reasoning-level, and retry-policy checks match dsh's messages.
* Keys go from the form to dsh's credential store and are never read back; the screen shows dsh's masked preview. React Native has no key event on a masked field, so removing a saved key is a "Clear saved key" button instead of Backspace.
* Provider settings are volatile in dsh, and the Bundle enables dsh's profile configuration reload, so running sessions pick up changes on their next request. A provider's proxy is installed when its session starts, so proxy changes apply to sessions started afterwards. Paseo's model list follows through the catalog revision.

### Consequences

* Good, because dsh validates every change and writes it into the profile with comments kept, and the screen offers what dsh Web offers.
* Good, because keys never reach Paseo or the plugin.
* Bad, because the plugin now writes the Harness Profile's `cordis.patch.yml` through dsh, and dsh's config editor may reformat values it rewrites (for example, `input: [text, image]` becomes a block list).
* Bad, because the client's rules copy dsh Web's and must follow it when dsh changes them.
* Bad, because every load, save, and fetch starts a dsh process (about one second).

### Confirmation

An end-to-end test reads the snapshot, stores a key, adds a custom API with its key, has a stale save refused, discovers a known route's models, and deletes the custom API with its key. Unit tests cover the operation diff, the key field's states, model and reasoning-level checks, the picker merge, and retry-policy checks. In Paseo's web app, adding a catalog provider with a key, its saved-key state, deleting it, and fetching a custom API's models were checked against a real profile.

## Pros and Cons of the Options

### Reimplement dsh Web's Models page on dsh's settings service

* Good, because dsh owns validation, persistence, and keys.
* Bad, because the screen's rules are a copy.

### Write `cordis.patch.yml` from the plugin

* Good, because no dsh process is needed.
* Bad, because the plugin would duplicate dsh's validation and YAML handling and race dsh's own writers.

### Keep a separate plugin-owned patch layer

* Good, because the user's hand-written file is never touched.
* Bad, because dsh's settings service writes only the active profile's patch, so the layer would need its own writer and validation, and two layers could set the same provider.

## More Information

The behaviour was taken from dsh 0.2.2-rc.5's `dsh-client-ui-settings-models`, `dsh-settings`, `dsh-llm`, and `dsh-llm-pi-ai` sources.
