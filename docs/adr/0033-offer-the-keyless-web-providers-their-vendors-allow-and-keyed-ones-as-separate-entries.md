---
number: 33
title: Offer the keyless Web providers their vendors allow, and keyed ones as separate entries
status: accepted
date: 2026-12-15
links:
- target: 62
  kind: amendedby
---

# Offer the keyless Web providers their vendors allow, and keyed ones as separate entries

## Context and Problem Statement

ADR 32 lets the Bundle order any number of Web providers. Which should it offer, and how should keys and defaults work?

websearch-mcp, the user's Go MCP server and the model for this work, searches through Nous Research's Perplexity gateway and fetches through Exa, Parallel, Firecrawl, and Keenable, all without keys, while presenting itself as Hermes Agent. Live checks on 2026-12-15 with a neutral User-Agent found:

* Exa's hosted MCP (`web_search_exa`, `web_fetch_exa`), Parallel's Search MCP (`web_search`, `web_fetch`), Firecrawl (`/v2/search`, `/v2/scrape`), and Keenable (`/v1/search/public`, `/v1/fetch/public`, with any app name in `X-Keenable-Title`) all search and fetch without a key, and their docs offer this for free, rate-limited use. Jina Reader fetches without a key; Jina's search now needs one.
* Nous's gateway answers 403 unless the client claims to be Hermes Agent. Nous documents no anonymous access for other clients, and its terms forbid getting around access controls.
* DuckDuckGo has no official API. Its HTML pages can be scraped, but that is not sanctioned.

For keyed use, the user named TinyFish's TinySearch and TinyFetch, which are free with a key (30 searches a minute, 1,000 fetched URLs a day). Of the other keyed services surveyed, Tavily (1,000 free credits a month) and Brave Search (a $5 monthly credit, card required) were chosen. Google's Custom Search JSON API is closed to new customers, and Bing's API is retired.

## Decision Drivers

* Search and fetch must work out of the box, with no key.
* The plugin is published on npm and in Paseo's registry, so it should use each service only as its vendor offers it.
* A user who adds a key should get its higher limits without losing the free path.
* Keys stay out of settings files, as on the Models tab (ADR 17).

## Considered Options

* Vendor-offered keyless Web providers plus keyed ones, with keyless and keyed as separate entries
* The same, plus DuckDuckGo, Nous, or both, switched off by default
* One entry per vendor that uses a key when one is set

## Decision Outcome

Chosen option: "Vendor-offered keyless Web providers plus keyed ones, with keyless and keyed as separate entries", as the user chose.

* Keyless Web providers: Exa, Parallel, Firecrawl, and Keenable (search and fetch), Jina Reader (fetch), and dsh's Direct fetch (`http`).
* Keyed Web providers: TinyFish (TinySearch and TinyFetch), Tavily (search and extract), Brave Search (search), the keyed APIs of Exa, Parallel, Firecrawl, Keenable, and Jina (search and Reader), and DeepSeek's three (DeepSeek Search API, DeepSeek server-side search, DeepSeek Fetch API) as dsh registers them.
* Nous and DuckDuckGo are left out. The Bundle never presents itself as another product: it sends `User-Agent: paseo-harness/<version>` and `X-Keenable-Title: paseo-harness`.
* A vendor that works both ways has two entries, for example Exa (keyless) and Exa (API key). Each has its own place, switch, and cooldown, so the free path is used first and the key takes over when the free one is limited.
* Keys are one per vendor, entered below the lists in the Web search and fetch dialog, and stored in dsh's credential store under the vendor's usual name: `TINYFISH_API_KEY`, `TAVILY_API_KEY`, `BRAVE_API_KEY`, `EXA_API_KEY`, `PARALLEL_API_KEY`, `FIRECRAWL_API_KEY`, `KEENABLE_API_KEY`, `JINA_API_KEY`. As with the Models tab's keys, an environment variable of that name, or one in a `.env` file dsh reads, also works. DeepSeek's entries use the key from the Models tab, and the dialog says so instead of asking again.
* Searches ask for snippets only, not page content, because dsh's tool keeps at most 800 characters per source.
* The default lists, as the user chose, put keyless entries first. Everything is switched on except DeepSeek's entries:
  * Search: Exa, Parallel, Keenable, Firecrawl (keyless); TinySearch, Tavily, Brave Search; Exa, Parallel, Firecrawl, Keenable, Jina (API key); DeepSeek Search API and DeepSeek server-side search (off).
  * Fetch: Direct fetch; Jina Reader, Exa, Parallel, Firecrawl, Keenable (keyless); TinyFetch, Tavily; Jina Reader, Exa, Parallel, Firecrawl, Keenable (API key); DeepSeek Fetch API (off).
* Direct fetch leads the fetch list because it sends the URL to no one and spends no allowance. It counts 403, 429, 5xx, and an empty body as failures, so a blocked page moves on; 404 and 410 are returned as they are, because every other Web provider would see the same.
* Keyed entries without a key are skipped until one is set. DeepSeek's entries are off because they would charge a key the user may have entered only for models.
* The README and OVERVIEW name where queries and URLs go.

### Consequences

* Good, because search and fetch work with no key and no account, through services offered for that use.
* Good, because a key adds capacity behind the free path without replacing it.
* Bad, because by default search queries go to Exa, Parallel, Keenable, and Firecrawl, and URLs that Direct fetch cannot serve go to Jina, Exa, Parallel, Firecrawl, and Keenable. Keenable states that it logs and stores keyless queries and URLs.
* Bad, because keyless limits are per IP address, mostly unpublished, and can change or end without notice. Exa's keyless access works only over direct IPv4, so behind a proxy it fails and the next entry serves.
* Bad, because a key in a workspace's `.env` file is used without being entered.
* Bad, because the lists are long, about 14 entries each, and many vendors' APIs must be maintained.

### Confirmation

Unit tests cover each Web provider's response mapping, its error classification (rate limit, exhausted allowance, a limit on one site, authentication, a failed page), and that the default lists name exactly the Web providers the Bundle registers. The keyless Web providers are tested against recorded responses; the keyed ones, which were built without keys, against the responses their vendors document. CI does not call live services. Before a release, each keyless Web provider is checked by hand against its live endpoint with the published User-Agent, and each keyed one with a key.

## Pros and Cons of the Options

### Vendor-offered keyless Web providers plus keyed ones, with keyless and keyed as separate entries

* Good, because every service is used as its vendor offers it.
* Good, because the user controls when a key is spent.
* Bad, because a vendor that works both ways takes two rows in each list.

### The same, plus DuckDuckGo, Nous, or both, switched off by default

* Good, because it adds keyless search capacity.
* Bad, because Nous requires the plugin to pose as Hermes Agent, against Nous's terms.
* Bad, because scraping DuckDuckGo is not sanctioned and breaks when the page changes.

### One entry per vendor that uses a key when one is set

* Good, because the lists are shorter.
* Bad, because once a key is set, the free path is no longer used first.

## More Information

Endpoints and terms, checked on 2026-12-15 and, for the keyed APIs, against their docs on 2026-12-16:

* Exa: keyless at `https://mcp.exa.ai/mcp` ([docs](https://docs.exa.ai/reference/exa-mcp.md)); keyed at `https://api.exa.ai/search` (`type: auto`, highlights as snippets) and `/contents`, with `x-api-key` ([docs](https://docs.exa.ai/reference/search)).
* Parallel: keyless at `https://search.parallel.ai/mcp`, which `https://mcp.parallel.ai/mcp` replaces for new installs ([docs](https://docs.parallel.ai/integrations/mcp/search-mcp.md)); keyed at `https://api.parallel.ai/v1/search` (`search_queries` is required, `mode: fast`) and `/v1/extract`, with `x-api-key` ([docs](https://docs.parallel.ai/api-reference/search/search.md)).
* Firecrawl: `https://api.firecrawl.dev/v2/search` and `/v2/scrape`, with or without `Authorization` ([docs](https://docs.firecrawl.dev/authentication.md)). Keyless `/v1` was removed on 2026-12-10. A keyless caller over its daily cap is refused with a sign-up link, which the Bundle treats as a limit.
* Keenable: keyless at `/v1/search/public` and `POST /v1/fetch/public`; the GET form of fetch sunsets on 2027-03-01 ([docs](https://docs.keenable.ai/guides/keyless-access.md)). Keyed at `/v1/search` and `/v1/fetch` with `X-API-Key`. A fetch reports a failed page, including a site that needs a key, inside an HTTP 200 answer.
* Jina: Reader at `https://r.jina.ai/`, sent the URL in a POST body (20 requests a minute without a key). Without a format header it returns the page's main content as Markdown; `X-Return-Format: markdown` would return the whole page. Search at `https://s.jina.ai/` (key required) with `X-Respond-With: no-content` returns snippets only ([source](https://github.com/jina-ai/reader)).
* TinyFish: `GET https://api.search.tinyfish.ai/` and `POST https://api.fetch.tinyfish.ai` with `X-API-Key` ([docs](https://docs.tinyfish.ai/llms.txt)). Its official SDK lists no license, so the Bundle calls the HTTP API directly. A used-up daily allowance carries no `Retry-After`; it resets at midnight UTC.
* Tavily: `https://api.tavily.com/search` and `/extract` with a Bearer key; 432 and 433 mean a used-up plan or pay-as-you-go limit ([docs](https://docs.tavily.com/documentation/api-reference/endpoint/search)).
* Brave Search: `https://api.search.brave.com/res/v1/web/search` with `X-Subscription-Token`; an invalid key gets 422, and `X-RateLimit-Reset` lists the per-second and the monthly window. Its terms forbid storing results beyond transient use.
* Nous: the gate is described in websearch-mcp's `internal/nous/config.go`; [terms](https://portal.nousresearch.com/terms) §10.1.

ADR 34 decides which Web providers may receive internal URLs.
