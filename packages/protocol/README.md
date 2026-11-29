# @supermomonga/paseo-harness-protocol

The newline-delimited JSON messages exchanged over stdio between the paseo-harness Paseo provider plugin (host) and the paseo-harness dsh bundle (harness). Paseo's own `ProviderInput` and `ProviderEvent` travel unchanged; the extra messages carry the session's Paseo context, child-agent requests, completion notices for child agents, and settings actions.

Part of [paseo-harness](https://github.com/supermomonga/paseo-harness).
