---
number: 34
title: Fetch internal URLs only with direct fetch
status: accepted
date: 2026-12-15
---

# Fetch internal URLs only with direct fetch

## Context and Problem Statement

Most fetch Web providers (ADR 33) fetch a URL by sending it to a third-party service. Agents often fetch internal URLs: a dev server on localhost, a service on the LAN, an intranet wiki. Sending those to a third party discloses internal hostnames and paths, and the service cannot reach them anyway. dsh's Direct fetch (`http`) reaches internal addresses; its description says so, and it blocks no private ranges. With ADR 32's fallback, an internal URL that Direct fetch fails on would go down the list to every remote Web provider.

How should fetch treat internal URLs?

## Decision Drivers

* Internal hostnames and paths should not leave the machine through fetch.
* Fetching local and intranet pages, which agents do routinely, should keep working.
* The check should not break environments that reach the internet only through an HTTP proxy.

## Considered Options

* Fetch internal URLs only with Direct fetch
* Treat internal URLs like any other
* Refuse internal URLs everywhere

## Decision Outcome

Chosen option: "Fetch internal URLs only with Direct fetch", as the user chose.

* A URL is internal when its host is `localhost`, ends in `.localhost`, `.local`, or `.internal`, or is an IP address in a loopback, private, link-local, shared (100.64.0.0/10), unique local, or unspecified range, IPv4-mapped IPv6 included. A host name is also internal when any address its DNS lookup returns is.
* An internal URL goes only to Direct fetch. Every other entry is skipped, and the result names the reason. When Direct fetch is switched off, the fetch fails and says why.
* A host whose DNS lookup fails is not treated as internal, so environments that resolve external names only through a proxy keep working.
* Direct fetch itself is unchanged: it reaches internal and public addresses, follows only same-origin redirects, and asks no approval.

### Consequences

* Good, because internal hostnames and paths are not sent to third parties by fetch.
* Good, because local and intranet pages stay fetchable.
* Bad, because each fetch that would go to a remote Web provider first looks the host up.
* Bad, because a name that resolves only on a VPN that is down, or that split-horizon DNS resolves publicly, is still sent out.
* Bad, because search queries are not covered; an agent can still put an internal name in a query.

### Confirmation

Unit tests classify literal hosts, IPv4 and IPv6 ranges including mapped addresses, and DNS answers, and check that the walk passes over an excluded entry with its reason. An end-to-end test against dsh checks that Direct fetch serves an internal URL, and that when it fails, every other Web provider is named as skipped for the URL being internal.

## Pros and Cons of the Options

### Fetch internal URLs only with Direct fetch

* Good, because nothing internal leaves through fetch, and intranet pages stay reachable.
* Bad, because it adds a DNS lookup.

### Treat internal URLs like any other

* Good, because it needs no check.
* Bad, because internal hostnames and paths reach third parties whenever Direct fetch fails.

### Refuse internal URLs everywhere

* Good, because it also blocks requests to local services the agent should not reach.
* Bad, because agents can no longer read local dev servers or intranet documents, which dsh's Direct fetch allows today.

## More Information

websearch-mcp's `checkPublicURL` checks only the literal host, which suffices there because the vendor does the fetching; here the check decides whether the URL leaves the machine, so it also consults DNS.
