---
number: 48
title: Name MCP tools from dsh's tool names and show auto-save state in the chat footer
status: accepted
date: 2026-12-20
links:
- target: 51
  kind: amendedby
---

# Name MCP tools from dsh's tool names and show auto-save state in the chat footer

## Context and Problem Statement

Paseo 0.20.3 names the MCP server and tool on tool cards and approval cards through an optional
`mcp: { server, tool }` on provider tool calls and permission requests. paseo-harness did not set
it, so Paseo could only show dsh's packed `mcp__<server>__<tool>` name. The same parser already
existed privately in `permissions.ts` for Paseo's MCP preapproval policy.

Paseo 0.20.3 also adds `client.addChatFooterItem`, a per-agent slot at the bottom of a chat. Auto
memory extraction runs in the background after completed turns, and its running state, failures,
and conflicts with another writer are currently visible only in logs or on the Memory panel, which
the user has to open first. Older Paseo releases (0.20.0-0.20.2) remain supported and have neither
API.

## Decision Drivers

* Paseo's tool cards, approval cards, and future MCP tool policies need the real server and tool
  names, not a provider-specific spelling.
* Do not guess an MCP identity when the tool name does not carry dsh's unambiguous
  `mcp__<server>__<tool>` shape.
* Make auto-save failures and conflicts noticeable without cluttering the chat with normal saves.
* Keep the plugin working on Paseo 0.20.0-0.20.2 without raising `requirements.paseo`.

## Considered Options

* Parse dsh's `mcp__<server>__<tool>` in one shared helper and use it for tool cards, approval
  requests, and preapproval; add an auto memory chat footer card guarded by
  `if (!client.addChatFooterItem)`.
* Leave `mcp` unset and rely on Paseo to parse tool names; show extraction state only in the
  Memory panel.
* Require Paseo 0.20.3 and use the new fields without a compatibility guard.

## Decision Outcome

Chosen option: "Parse dsh's `mcp__<server>__<tool>` in one shared helper and use it for tool cards,
approval requests, and preapproval; add an auto memory chat footer card guarded by
`if (!client.addChatFooterItem)`", because it fits dsh's stable MCP naming, keeps older apps
working, and surfaces only actionable auto-save states.

* `mcpToolIdentity(toolName)` in the Bundle returns `{ server, tool }` for
  `mcp__<server>__<tool>` and `undefined` for every other spelling. Tool call timeline items and
  permission requests include `mcp` only when the helper returns an identity; MCP preapproval uses
  the same helper.
* The Bundle reports `memory.extraction` in `HarnessState`: `running`, the latest recorded outcome
  as `last`, and an `error` for failed or conflicted extractions. The Provider Plugin carries it
  through `AgentUiState.memory`, clearing `running` when a session goes offline.
* A chat footer item renders only while extraction is running or when the latest extraction failed
  or was skipped because another writer changed memory during extraction. It shows the state and
  an **Open Memory** button that opens the Memory agent panel. Null results render nothing, keeping
  empty chats unchanged.
* `requirements.paseo` stays `>=0.20.0`; the client checks `if (!client.addChatFooterItem)` so
  Paseo 0.20.0-0.20.2 keep every other plugin surface without the footer card.

### Consequences

* Good, because Paseo's tool and approval cards show the server and tool names for dsh's MCP tools,
  and Paseo's MCP preapproval keeps matching the same names.
* Good, because users notice background auto-save failures and conflicts from the chat and can jump
  straight to the Memory panel.
* Bad, because the plugin keeps one compatibility branch for Paseo releases without the chat footer
  API.
* Bad, because every root agent now reports extraction status in its UI state subscription.

### Confirmation

Bundle unit tests cover MCP identity parsing, non-MCP names staying unset, and MCP preapproval
matching by server and tool. End-to-end tests run a stdio MCP server and check the `mcp` identity on
approval requests and completed tool calls, and that preapproval skips the Ask-mode prompt. Provider
and client tests cover the `agents.state` schema and when the footer card is hidden or shown.
End-to-end memory tests check running, failed, and conflicted extraction states.
