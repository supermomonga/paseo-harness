---
number: 49
title: Declare Paseo's tool policy capability and scale plugin text with theme.fontSize
status: accepted
date: 2026-12-20
---

# Declare Paseo's tool policy capability and scale plugin text with theme.fontSize

## Context and Problem Statement

Paseo 0.21.0 adds tool policies on every provider: Paseo sends `config.toolPolicy` to a provider
connection only when the provider advertises `permission.tool_policy`, and it applies
`unmatched: "deny"` on its side by answering permission requests that still reach it with a deny.
The Bundle already parses MCP tool identities (ADR 48) and skips the Ask-mode confirmation for
preapproved MCP tools, but the Provider Plugin did not advertise the capability, so Paseo never
sent the policy.

Paseo 0.21.0 also exposes optional font-size tokens through `theme.fontSize`, scaled by Settings >
Appearance (Interface, Content, and Code size), together with other optional plugin APIs:
`ProjectIcon`, `client.sidebarView`, required daemon plugins, notifications from agent tools,
`agent.open.before` capabilities, and cleanup returns from subscription handlers. Older apps
(0.20.0-0.20.3) remain supported and have neither `theme.fontSize` nor
`permission.tool_policy`.

Which 0.21.0 additions should paseo-harness adopt, and how should it stay compatible with older
Paseo releases?

## Decision Drivers

* Let Paseo's tool policy preapprove MCP tools in Ask mode and deny unmatched requests without
  changing the Bundle's approval flow.
* Make the plugin's panels, settings, and popovers follow Paseo's Interface, Content, and Code
  text sizes.
* Keep `requirements.paseo` at `>=0.20.0` by feature-detecting every 0.21-only client API and
  using numeric fallbacks.
* Avoid features with no plugin surface here (project icons, sidebar views, required-plugin
  status, notifications, open hooks).

## Considered Options

* Advertise `permission.tool_policy`; read `theme.fontSize` with numeric fallbacks; leave other
  0.21-only APIs unused
* Raise `requirements.paseo` to `>=0.21.0` and use the new APIs directly
* Keep the 0.20.3 capability set and fixed font sizes

## Decision Outcome

Chosen option: "Advertise `permission.tool_policy`; read `theme.fontSize` with numeric fallbacks;
leave other 0.21-only APIs unused", because it enables Paseo's tool policy and font-size settings
where available without dropping 0.20.x apps or daemons.

* `SUPPORTED_CAPABILITIES` includes `permission.tool_policy`. Paseo 0.21 passes
  `config.toolPolicy` to the Bundle, whose existing `Permissions.skipsConfirmation` skips the
  Ask-mode confirmation for preapproved MCP tools. Paseo 0.20.x does not offer the capability, so
  negotiation omits it and behavior is unchanged. Paseo still handles `unmatched: "deny"` by
  answering permission requests with a deny; the Bundle keeps asking for non-preapproved tools and
  honors the deny.
* `packages/provider/client/typography.ts` maps interface text to `sm`/`base`/`lg`, readable prose
  (the Goal objective and its editor) to `content`, and monospace/code displays to `code`, with
  numeric fallbacks matching Paseo's defaults (`sm` 12, `base` 14, `lg` 16, `content` 15, `code`
  12). Line heights scale at Paseo's ~1.4 ratio. Older apps without `theme.fontSize` keep working.
* `requirements.paseo` stays `>=0.20.0`; README and OVERVIEW describe tool-policy preapproval and
  text-size following.
* The plugin does not use `ProjectIcon`, `client.sidebarView`, required-plugin registration,
  agent-tool notifications, or `agent.open.before`. Subscription handlers keep the abort-listener
  cleanup because older Paseo releases do not support cleanup returns.

### Consequences

* Good, because Paseo 0.21 users can preapprove MCP tools in Ask mode and see plugin text follow
  their appearance settings.
* Good, because Paseo 0.20.x users keep the same behavior with the same requirement.
* Bad, because the client keeps a numeric-fallback helper for hosts without `theme.fontSize`.
* Bad, because subscription cleanup stays on the older abort-listener pattern until the minimum
  Paseo version rises.

### Confirmation

A Provider Plugin unit test negotiates `permission.tool_policy` with a 0.21 capability list and
ignores an unknown capability. Bundle end-to-end tests cover preapproved MCP tools skipping the
Ask prompt, normal tools still asking under the same policy, and a deny response stopping the tool.
A client unit test checks the fallback sizes and the scaled sizes.
