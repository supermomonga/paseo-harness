# paseo-harness

Runs DeepSeek Harness (dsh) as a Paseo-dedicated coding agent: the `paseo-harness` Provider.

## How it works

For every session, the plugin starts dsh with the paseo-harness profile, using a Node.js and a dsh release that the plugin installs and manages itself, and its own dsh home directory. The profile's Bundle speaks Paseo's provider protocol directly over stdio, so Paseo shows streamed text and reasoning, typed tool cards, tasks, plan review, questions, approvals, usage, and turn metrics. The plugin adds a Goal pill, a background jobs pill and panel, and dsh's trajectory view (`/trajectory`), and supports rewinding the conversation. dsh's subagent tools and its workflow tool keep their names but create Paseo child agents, which appear in Paseo and are archived with their parent. Paseo's MCP servers, including tools from other plugins, are available in every session.

## Setup

- Paseo 0.18.1 or later. The managed runtime is pinned for macOS (arm64, x64), Linux (x64, arm64), and Windows (x64, arm64); so far it has been tested on Linux x64 only.
- Settings → Plugins → paseo-harness → Runtime installs Node.js 24.22.3 from nodejs.org and dsh 0.2.2-rc.5 from registry.npmjs.org, verified against pinned hashes. dsh's install takes about 1.3 GB.
- Settings → Plugins → paseo-harness → Models works like dsh Web's Models page: API keys, catalog providers and custom APIs (OpenAI-, Anthropic-, or Gemini-compatible), endpoints, model lists, reasoning levels, and retry policies. dsh validates and writes the changes into the profile's `cordis.patch.yml`, and keys into its own credential store.
- `PASEO_HARNESS_NODE`, `PASEO_HARNESS_DSH`, and `PASEO_HARNESS_HOME` in the daemon's environment replace the managed runtime or the data directory.

## Capabilities and data

- Modes: Ask, Auto, Auto review (dsh's experimental per-call model review, without a sandbox), and Full access, mapped to dsh's permission presets. Approvals can be allowed once or for the session. Plan is a separate composer toggle that turns on dsh's plan mode under any of them.
- Data is stored under the daemon user's data directory (`paseo-harness`): the runtime, and a dsh home with the profile, credentials, and sessions. The user's own `~/.dsh` is not used.
- Prompts and tool results go to the LLM provider of the selected Route. The usage source asks DeepSeek's `/user/balance` with the stored key. dsh's default telemetry and session-log settings apply.
- Rewinding restores the conversation, not files. Each rewind keeps the previous dsh session in the plugin's data directory.
- Not supported yet: dsh agent teams, forked subagents, and cost display.
