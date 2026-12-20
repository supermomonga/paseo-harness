# Paseo Harness

Paseo Harness is an agent harness built for Paseo. Its agents appear in Paseo like any other agent, with streamed text and reasoning, tool cards with diffs, tasks, questions, approvals, plan review, child agents, usage, and turn metrics. Under the hood, it runs the agent loop and tools of DeepSeek Harness (dsh).

## How it works

For each Paseo session, the plugin starts dsh with its own profile and relays Paseo's provider protocol over stdio. The profile's Bundle maps dsh onto Paseo:

- dsh's `subagent` and `workflow` tools create Paseo child agents, which appear in Paseo and are archived with their parent.
- Paseo's MCP servers, including tools from other Paseo plugins, are connected to every session.
- Approvals follow Paseo's tool policy: preapproved MCP tools skip the Ask-mode confirmation, and Paseo can deny unmatched requests without showing a card.
- Panels, settings, and popovers follow Paseo's Interface, Content, and Code text sizes.
- Before archiving a workspace, Paseo Harness warns about dsh background jobs still running in its agents and about auto memory saved in a projectless workspace whose Paseo-managed folder will be deleted.
- dsh's goal, background jobs, and trajectory get their own composer pills and panels. "Rewind to this message" forks the dsh session at that point.
- Auto memory gives each project or workspace a generated index and Markdown topic files in the Harness Home. Root agents read and save them through dedicated memory tools, and `/memory` opens a Memory panel to edit topics and control the automatic extraction that runs after completed turns. A card at the bottom of the chat shows when auto-save failed or was skipped by a conflict and opens the Memory panel. A projectless workspace keys its memory by its folder path; if Paseo deletes its managed folder on archive, the memory stays in the Harness Home and is reused when the workspace is restored.

The modes are dsh's permission presets: Read only, Workspace write (the default), Ask, Full access, and Auto review. Auto review is dsh's experimental mode in which the agent's own model reviews each tool call before it runs, without a sandbox. Plan is a separate composer toggle for dsh's plan mode.

## Setup

- Paseo 0.22.0 or later, on macOS (arm64, x64), Linux (x64, arm64), or Windows (x64, arm64). So far it has been tested on Linux x64.
- Open the plugin's **Runtime** tab and choose **Install**, or **Update** on Paseo's provider page. Nothing is downloaded until you do. Setup downloads Node.js 24.22.3 from nodejs.org and checks it against a pinned SHA-256. It then installs dsh 0.3.0-rc.4 and its dependencies from registry.npmjs.org with `npm ci` and the lockfile shipped in the plugin, so every package is fixed by version and integrity. The plugin's manifest approves the install scripts of four dependencies at their locked versions, and npm runs no others: `node-pty` and `koffi` check their prebuilt native binaries and build from source only when none loads, `@deepseek-ai/dsh-subprocess-local` makes node-pty's helper executable, and `protobufjs` checks how its dependents declare it. The runtime takes about 1.1 GB.
- On the **Models** tab, add a model provider and its API key: the official DeepSeek API, a provider from dsh's built-in catalog (OpenAI, Anthropic, OpenRouter, Groq, and others), Command Code, Experiential Labs, Mistral Vibe, Sakura AI Engine, or any OpenAI-, Anthropic-, or Gemini-compatible endpoint. dsh keeps keys in its own credential file, and the plugin shows them only masked.
- Optional: `PASEO_HARNESS_NODE` and `PASEO_HARNESS_DSH` in the daemon's environment use your own Node.js and dsh instead, and `PASEO_HARNESS_HOME` moves the data directory.

## Settings

- **Models**: keys, endpoints, model lists, reasoning levels, and retry policies, as on dsh Web's Models page. Each provider can have its own HTTP or HTTPS proxy. For OpenCode Go, Command Code, Experiential Labs, Mistral, and Mistral Vibe, the tab and Paseo's usage view show how much of the plan's limits is used; Command Code's monthly percentage is computed from the plan's monthly credit allowance as Command Code's CLI does, with remaining credits also shown in dollars; Mistral reads its API monthly budget and Mistral Vibe its Vibe monthly budget.
- **Model Router**: named Model Routers that an agent picks as its model. Each lists models from your providers in priority order, and each request goes to the first one that can serve it. When a plan's quota or credit runs out, or a model keeps failing after its retries, the next one takes over within the same request, and the router goes back when the first one recovers. What one agent learns applies to every agent; the tab shows each model's state and usage, and the context-window popup shows the quota of the active model's provider.
- **Plugins**: settings of dsh's own plugins: shell timeouts and output limits, parallel tool calls, the order of the web search and fetch providers and their API keys, subagent depth and count, the goal round limit, the persona text of the system prompt, and the session log upload; and the Harness Home's global `AGENTS.md`, which every agent receives alongside the shared `~/.agents/AGENTS.md` and each project's `AGENTS.md`.
- **Memory**: the global **Auto memory** and **Auto-save memories** switches, with a pointer to the per-agent `/memory` panel for editing a project's or workspace's memory topics.
- **Runtime**: installs, repairs, or removes the runtime.

## Data and access

- Prompts, the conversation, files the agent reads, and tool results go to the provider of the selected model, through that provider's proxy when one is set. With a Model Router, they go to the provider of the model that serves each request, chosen by the plugin on your machine. In Read only, Workspace write, and Ask, dsh runs commands in its sandbox; Full access and Auto review run them without one.
- dsh's session log upload is off by default: the session log is not sent to the official DeepSeek API unless you turn it on on the Plugins tab to help improve DeepSeek's models. dsh's telemetry is in its default feedback-only mode: it uploads a session's log only when you send feedback with dsh's `/feedback` command. A non-empty `DSH_TELEMETRY_DISABLED` in the daemon's environment turns it off.
- The `web_search` and `web_fetch` tools need no key. They send search queries, and URLs that Direct fetch (which fetches from your machine) cannot serve, to the switched-on web providers in order until one answers. By default these are Exa, Parallel, Keenable, and Firecrawl for searches, and Jina Reader, Exa, Parallel, Firecrawl, and Keenable for fetches, all without a key. Keenable logs and stores the queries and URLs it receives without a key. TinyFish, Tavily, Brave Search, and the keyed APIs of Exa, Parallel, Firecrawl, Keenable, and Jina are used once you add their keys; DeepSeek's search and fetch services are off by default. URLs on your machine or local network go only to Direct fetch. Requests identify themselves as paseo-harness.
- Usage readings call the provider's own usage API with the stored key: OpenCode Go, Command Code, Experiential Labs, Mistral (its API monthly budget), Mistral Vibe (its Vibe monthly budget), and DeepSeek's balance. While a session uses the provider, the plugin reads it a few seconds after each response, and right after a Model Router's request to it fails for a quota or rate limit; otherwise it reads it every 10 minutes. Paseo's Usage view lists every configured account, and an agent's context-window popup shows only the current model's provider (or the active Route's provider for a Model Router). Sakura AI Engine appears in Paseo's Usage view with its **Free** plan label and 3,000 monthly chat requests; the service reports no used count, which is shown in Sakura's control panel. The plugin also reads Command Code's and Experiential Labs' model catalogs, Mistral Vibe's Vibe Code model catalog, and Sakura AI Engine's model list.
- Data stays in the daemon user's data directory (`~/.local/share/paseo-harness` by default, or `%LOCALAPPDATA%\paseo-harness` on Windows): the runtime, and a dsh home with the profile, credentials, and sessions. Your own `~/.dsh` is never read or written. After a plugin update, the plugin rewrites the profile's Bundle from its own copy before the next session; it keeps your settings file.
- Auto memory lives in the dsh home's `memory/` directory as plain Markdown files, keyed by the project's canonical root or a workspace's folder path. The index and topics the agent uses are sent to the selected model provider with its prompts and appear in session logs. Auto-save memories is on by default: after a completed turn, the plugin sends the recent turn and existing memory as an extra request to the session's current Route, using its quota; it is skipped in Ask and Read only modes. Likely secrets are refused by the memory store, and memory is never uploaded separately or shared with Claude Code.
- The global `AGENTS.md` edited on the **Plugins** tab lives as plain Markdown in the Harness Home. When agents receive it, it is sent to the selected model provider with prompts and recorded in session logs.

## Limitations

- dsh's agent-team tools and forked subagents are not available, because they need dsh's in-process subagents, which Paseo cannot track.
- Rewinding restores the conversation, not files.
- Cost is not shown, because dsh does not compute it. Token counts, cache rate, and context use are.
- Goal actions, job output, and the trajectory need the agent's session to be running.
- Auto memory is local to one machine: importing Claude Code memories, team or cloud sync, automatic consolidation, external editors, and subagent-specific memory are not available. Child agents do not use auto memory, and the Memory panel needs an agent Paseo still knows.
