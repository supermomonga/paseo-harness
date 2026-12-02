---
number: 26
title: Route each model provider through its own proxy
status: accepted
date: 2026-12-02
links:
- target: 17
  kind: amends
---

# Route each model provider through its own proxy

## Context and Problem Statement

The user wants a proxy per model provider. dsh applies one outbound proxy policy per process, read from `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, and `NO_PROXY` in the environment or the Harness Home's `.env`, and installs it as the process's undici dispatcher; `@deepseek-ai/dsh-http-proxy` says there is no narrower scope. It always connects loopback directly, accepts only HTTP and HTTPS proxies, and offers `createRouteDispatcher` to build a dispatcher from any such policy.

dsh's pi-ai adapter, which serves every `llm-pi-ai` provider and the Bundle's Command Code route (ADR 19), lets a plugin add headers to each request through the `llm-pi-ai/request-headers` waterfall (or the adapter's `prepareHeaders` option), knowing the request's provider and endpoint. DeepSeek's own adapter has no such hook. A proxy URL may carry a user name and password.

How should a provider get its own proxy?

## Decision Drivers

* A request should go through its own provider's proxy, even when providers share a host.
* Requests the user did not route should keep dsh's policy.
* A proxy password should not land in the settings file.

## Considered Options

* Mark each request with its provider, and route marked requests in a process dispatcher
* Route by each provider's endpoint host
* Leave it to dsh's single environment policy

## Decision Outcome

Chosen option: "Mark each request with its provider, and route marked requests in a process dispatcher", because the adapter knows each request's provider, and the dispatcher is where dsh itself routes.

* Proxy URLs are kept in dsh's credential store under one reference, `PASEO_HARNESS_PROXIES`, as a JSON object by provider. The Models tab's provider dialog gains a Proxy field: it shows the saved URL with its password hidden, takes a new one (HTTP or HTTPS, checked before saving), or removes it. Deleting a provider removes its proxy. The `models.apply` step `proxy` writes it.
* At startup each dsh process reads the proxies once, builds one dispatcher per provider with `createRouteDispatcher` (keeping dsh's loopback bypass), and replaces the process dispatcher with one that routes a request carrying `x-paseo-harness-proxy-route` through that provider's proxy, after removing the header, and passes everything else to dsh's own dispatcher.
* The header is added through `llm-pi-ai/request-headers` and Command Code's `prepareHeaders`, and to the Bundle's own requests to a provider (Command Code's catalog and plan, and the usage readers of ADR 18), only when that provider has a proxy.
* DeepSeek's adapter cannot mark its requests, so a proxy for `deepseek-official` routes every request to its API host (its base URL, `DEEPSEEK_BASE_URL`, or `api.deepseek.com`), web search there included.
* The Bundle reports ready only after the proxies are installed, and Command Code's route waits for them before fetching its catalog. Agents started after a change use it.

### Consequences

* Good, because each provider's requests, and only those, go through its proxy.
* Good, because proxies keep dsh's own policy semantics, and passwords stay in the credential store.
* Bad, because a running agent keeps the proxies it started with.
* Bad, because DeepSeek's proxy is by host, and SOCKS proxies are not possible, as in dsh.
* Bad, because the routing replaces dsh's process dispatcher, which dsh does not document as an extension point.

### Confirmation

Unit tests cover removing the header in each shape undici passes headers, and the URL checks and masking. An end-to-end test adds a provider whose model server listens on a LAN address, sets its proxy, and finds the request tunnelled through a test proxy with the header removed and the reply delivered; a SOCKS URL is refused, and removing the proxy clears the credential. In Paseo, a proxy set on Command Code was stored in the credential store with the patch unchanged, shown with its password hidden, and carried the agent's request and the usage reading after it (`CONNECT api.commandcode.ai:443`) while other hosts stayed direct; Remove cleared it.

## Pros and Cons of the Options

### Mark each request with its provider

* Good, because routing follows the provider, not the host.
* Bad, because it needs the adapter's header hook, which DeepSeek's adapter lacks.

### Route by each provider's endpoint host

* Good, because it needs no hook.
* Bad, because catalog providers such as OpenCode Go declare no endpoint of their own, and providers sharing a host could not have different proxies.

### Leave it to dsh's single environment policy

* Good, because it needs nothing new.
* Bad, because every provider then shares one proxy, set by hand in a file.
