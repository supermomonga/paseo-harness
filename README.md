<div align="center">

<img src="packages/provider/assets/icon.png" alt="" height="96" />

# Paseo Harness

*The agent harness built for Paseo.*

[![CI](https://img.shields.io/github/actions/workflow/status/supermomonga/paseo-harness/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/supermomonga/paseo-harness/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/@supermomonga/paseo-harness-provider?style=flat-square)](https://www.npmjs.com/package/@supermomonga/paseo-harness-provider)
[![Paseo](https://img.shields.io/badge/Paseo-%3E%3D0.22.0-blue?style=flat-square)](https://paseo.sh)
[![License](https://img.shields.io/github/license/supermomonga/paseo-harness?style=flat-square)](LICENSE)

[Features](#features) • [Installation](#installation) • [Getting started](#getting-started) • [Usage](#usage) • [Data and privacy](#data-and-privacy) • [Limitations](#limitations)

<img src="packages/provider/assets/listing/1-overview.webp" alt="Paseo Harness, the agent harness built for Paseo" width="800" />

</div>

Paseo Harness is a [Paseo](https://paseo.sh) plugin that adds an agent provider made to run inside Paseo. Its agents work through Paseo itself: their steps are Paseo's timeline cards, their subagents are Paseo agents, and their approvals, plans, tools, and usage go through Paseo's own UI.

Under the hood, it runs [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (dsh), so you can use DeepSeek's API, providers from dsh's catalog, Command Code, Experiential Labs, Fireworks Nexus, Mistral Vibe, Sakura AI Engine, Vercel Token Pass, RouterPlus Pass, or any OpenAI-, Anthropic-, or Gemini-compatible endpoint.

## Features

- **Every step in Paseo's timeline**: streamed text and reasoning, tool cards with diffs, Paseo's task list, questions, images, structured output, and turn metrics.
- **Child agents are Paseo agents**: when the agent starts subagents, each child appears in Paseo, where you can open it, and is archived with its parent.
- **Paseo's tools in every session**: Paseo's MCP servers, including tools from other Paseo plugins, are connected to every session. Paseo's system prompt and agent profiles apply too.
- **Permission modes and plan mode**: five modes from Read only to Full access, approvals you can remember for the session, Paseo's MCP tool preapproval and unmatched-deny tool policies, and a plan toggle with Paseo's plan review.
- **Follows Paseo's appearance**: the plugin's panels, settings, and popovers use Paseo's Interface, Content, and Code text sizes.
- **Goals, background jobs, and the trajectory**: pills above the composer and panels to follow long-running work, and "Rewind to this message".
- **Archive checks**: before you archive a workspace, Paseo Harness warns about dsh background jobs still running in its agents and about auto memory saved in a projectless workspace whose Paseo-managed folder will be deleted.
- **Auto memory**: agents can save durable notes in a project's or workspace's own memory, `/memory` opens a panel to review, edit, and clear them and to control automatic extraction, and a card at the bottom of the chat surfaces auto-save failures and conflicts.
- **Harness profiles**: give each kind of work its own dsh plugins, system prompt, Skills, and environment variables, and pick the profile next to the mode, or set one as a project's default. **Global** holds what every profile shares.
- **dsh plugins and Skills**: add them from npm, a Git repository, a tarball, or a folder on the plugin's **Harness profiles** tab, and update them there.
- **Global instructions**: edit the Harness Home's `AGENTS.md`, which every agent receives alongside each project's `AGENTS.md`, on the same tab.
- **Any model provider**: add providers, keys, endpoints, model lists, reasoning levels, retry policies, and per-provider proxies on the plugin's **Models** tab.
- **Model Routers**: pick a named list of models as the agent's model. When one plan's quota or credit runs out, the next model takes over within the same request, and the Router goes back when the plan recovers.
- **Plan limits at a glance**: OpenCode Go, Command Code, Experiential Labs, Fireworks Nexus, Mistral, Mistral Vibe, and Vercel Token Pass usage, your DeepSeek balance, and the plan labels of Sakura AI Engine and RouterPlus Pass, in Paseo's Usage view and in the context-window popup for the current model's provider (the active Route's provider for a Model Router).
- **One-click setup**: the plugin installs its own pinned Node.js and dsh. Your own `~/.dsh` is never read or written.

<details>
<summary>Screenshots</summary>

![The timeline of an agent fixing a failing test](packages/provider/assets/listing/2-timeline.webp)
![The permission mode menu](packages/provider/assets/listing/3-modes.webp)
![Choosing a model from the configured providers](packages/provider/assets/listing/4-models.webp)
![Editing a provider's key, proxy, retry policy, and models](packages/provider/assets/listing/5-providers.webp)
![Plan limits in Paseo's Usage view](packages/provider/assets/listing/6-usage.webp)
![The Harness profiles tab with a profile's settings and dsh plugins](packages/provider/assets/listing/7-profiles.webp)
![The settings of the built-in tools on the Built-in tools tab](packages/provider/assets/listing/10-tools.webp)
![The Runtime tab after setup](packages/provider/assets/listing/8-runtime.webp)
![A Model Router on the Model Router tab, its first Route resting until its 5-hour limit resets](packages/provider/assets/listing/9-router.webp)

</details>

## Installation

You need:

- Paseo 0.22.0 or later, on both the daemon and the app.
- macOS (arm64, x64), Linux (x64, arm64), or Windows (x64, arm64). So far it has been tested on Linux x64.
- About 1.1 GB of disk space for the runtime.
- An API key for at least one model provider.

Install the plugin from [Paseo's plugin gallery](https://paseo.sh/plugins/supermomonga/paseo-harness), or with its registry name:

```bash
paseo plugin add supermomonga/paseo-harness
```

> [!NOTE]
> The plugin's ID is `paseo-harness`, which you pass to other commands such as `paseo plugin update paseo-harness` and `paseo plugin logs paseo-harness`.
>
> The app asks once per host before it runs a plugin's code. Choose **Allow** so Paseo Harness's panels and settings tabs can run; you can change the choice later under **Settings → Plugins**.

<details>
<summary>Other methods</summary>

Install from npm (needs `npm` on the daemon's `PATH`):

```bash
paseo plugin add npm:@supermomonga/paseo-harness-provider
```

Install from the GitHub repository (needs `git` on the daemon's `PATH`):

```bash
paseo plugin add github:supermomonga/paseo-harness:packages/provider
```

</details>

## Getting started

1. Open **Settings → Plugins → Paseo Harness**.
2. On the **Runtime** tab, choose **Install**. Paseo's provider page offers the same step as **Update**. Nothing is downloaded until you do this.
3. On the **Models** tab, choose **Add provider** and enter its API key.
4. Create an agent with the **Paseo Harness** provider, and pick one of your models.

## Usage

### Modes

Each mode is one of dsh's permission presets.

| Mode | Asks before |
| --- | --- |
| Read only | anything beyond reading, such as editing files |
| Workspace write (default) | leaving the sandbox |
| Ask | editing files, running commands, MCP tools, and leaving the sandbox |
| Full access | nothing |
| Auto review | calls that the model's own review rejects |

In Read only and Workspace write, the agent may ask to retry a refused call with wider access, and that request comes to you as an approval. In Ask, approvals offer **Allow once**, **Allow for this session**, and **Deny**. MCP tools preapproved by Paseo's tool policy run in Ask without a confirmation card, and a policy set to deny unmatched requests rejects other tools without showing a card.

> [!WARNING]
> Full access and Auto review run commands without a sandbox. Auto review is dsh's experimental mode: before each tool call, the agent's model reviews it, and only a rejected call comes to you. It can allow unsafe calls or block useful ones, and each review spends tokens.

**Plan** is a separate toggle in the composer. With it on, the agent explores and writes a plan, then asks you to approve it. Approving turns the toggle off, and the agent carries out the plan in the same mode.

### Goals, background jobs, and the trajectory

- **Goal**: `/goal <objective>` sets a goal that the agent pursues over several rounds. The **Goal** pill summarizes its state and opens a panel in the sidebar where you can pause, resume, edit, complete, or clear it.
- **Background jobs**: while the agent runs background jobs, a pill opens a panel that follows their output and stops them. `/jobs` opens it at any time. A finished job appears in the timeline as a tool row, not as a notification.
- **Archiving**: when you archive a workspace, Paseo's archive confirmation includes Paseo Harness warnings for dsh background jobs still running in the workspace's agents and for auto memory that a projectless workspace's Paseo-managed folder will leave behind.
- **Trajectory**: `/trajectory` shows every prompt, model request, and tool call by turn, with durations, tokens, and cache use.
- **Rewind**: "Rewind to this message" on one of your messages rewinds the conversation to before it, and puts the message back in the composer. Files are not restored.

You can also open these panels from the Command Center (<kbd>⌘K</kbd> on macOS, <kbd>Ctrl+K</kbd> on Windows and Linux), or assign keys to them in **Settings → Shortcuts**.

### Auto memory

Each project or workspace has an auto memory for its paseo-harness agents: a generated index, `MEMORY.md`, and one Markdown topic file per memory. Agents read and save topics through their own tools instead of file tools in your checkout; the files live in the Harness Home under `memory/projects/`.

- **`/memory`** opens the Memory panel for a paseo-harness agent. It lists topics, edits their title, description, type, and Markdown content, creates and deletes topics, shows the generated index and its 200-line / 25,000-byte limit, and toggles **Auto memory** and **Auto-save memories**. The same two switches are on the plugin's **Memory** tab under **Settings → Plugins → Paseo Harness**.
- **Auto memory** is on by default. Agents read existing memories and save new or updated topics when something durable comes up.
- **Auto-save memories** is off by default. When on, after completed turns, the plugin asks the model to extract durable memories as small create/edit/replace operations. That is an extra model request per eligible turn on the session's current Route and uses its quota, with one repair request allowed when a response is truncated or invalid; it is skipped in Ask and Read only modes. Turn it on with the switch in the panel or on the Memory tab. The panel shows the last extraction's outcome, attempts, finish reason, token usage, and any discarded turn range. When extraction fails or is skipped because memory changed during the run, a card at the bottom of the chat shows the state and opens the Memory panel.
- Both switches apply to all paseo-harness agents, projects, and workspaces on this machine. A project's memory is shared by its linked worktrees; memories are local plaintext files and are not shared with Claude Code.
- In Read only, agents can read memory but the save tools refuse; in Ask, `memory_save` and `memory_delete` go through the normal tool approval.

A workspace with no project keys its memory by its folder path. Paseo deletes its managed folder when you archive the workspace, which leaves the memory files in the Harness Home under that path; restoring the workspace recreates the folder at the same path, so the memory is available again. Archiving warns you when saved memory would be left this way.

### Models and providers

The **Models** tab works like the Models page of dsh's web app:

- **Add provider** adds a provider from dsh's catalog (OpenAI, Anthropic, OpenRouter, Groq, and others), the official DeepSeek API, or a custom endpoint that speaks the OpenAI, Anthropic, or Gemini API.
- **Edit** sets or clears the key, and under **Customized settings** the base URL, the retry policy, the model list, and an HTTP or HTTPS proxy for that provider only.
- **Command Code**, **Experiential Labs**, **Fireworks Nexus**, **Mistral Vibe**, **Sakura AI Engine**, **Vercel Token Pass**, and **RouterPlus Pass** are built in. Enter the key or account token on the tab; environment variables do not supply provider keys. Paseo lists only the models your plan or key can use, and you can choose which of them to list. Fireworks Nexus uses its own key reference, `FIREWORKS_NEXUS_API_KEY`, separate from the built-in **Fireworks** provider and its `FIREWORKS_API_KEY`. It serves **Nexus Auto** (`auto`) and, when the account's Nexus plan allows choosing models, Fireworks' coding models from the serverless catalog, including their Flex routers; Flex Spot routers are not listed. Mistral Vibe lists the models in Mistral's Vibe Code catalog and sends requests to the plan's Vibe monthly budget; it uses its own key reference, `MISTRAL_VIBE_API_KEY`, so the built-in **Mistral** provider keeps `MISTRAL_API_KEY` for requests billed to the API monthly budget. Sakura AI Engine is set up for its Foundation Model Free Plan: models without tool calls are left out. Paseo's Usage view shows its **Free** plan label and the 3,000 monthly chat requests; the used count is shown in Sakura's control panel rather than through its API. Vercel Token Pass serves the eight models Vercel lists for Token Pass through AI Gateway, using its own key reference, `VERCEL_TOKEN_PASS_API_KEY`; both a standard AI Gateway key and a Token Pass-scoped key work. After the pass runs out, a standard key falls back to AI Gateway Credits, while a Token Pass-scoped key stops until the reset. RouterPlus Pass serves **DeepSeek V4.1 Flash 1214** (`deepseek/deepseek-v4.1-flash-1214`) through RouterPlus's OpenAI-compatible API, using its own key reference, `ROUTERPLUS_PASS_API_KEY`. Paseo's Usage view shows RouterPlus Pass with its **Pass** plan label and the three monthly allowance tiers; RouterPlus's API reports no pass usage, which is shown in RouterPlus's console.
- For **OpenCode Go**, **Command Code**, **Experiential Labs**, **Fireworks Nexus**, **Mistral**, **Mistral Vibe**, and **Vercel Token Pass**, the tab and Paseo's Usage view show how much of the plan's limits is used. Command Code's monthly percentage is computed from the plan's monthly credit allowance as Command Code's CLI does, and remaining credits are also shown in dollars. Mistral's reading follows the API monthly budget and Mistral Vibe's the Vibe monthly budget. Fireworks Nexus shows its plan label (Pro, Team, or Enterprise) and its monthly and 5-hour plan usage windows. Vercel Token Pass shows its monthly allowance and, on Token Pass, its 5-hour window (Token Pass Plus has none).

Keys are kept in dsh's own credentials file and are only shown masked; environment variables and `.env` files do not supply provider keys. Other settings are saved to a settings file, whose path the tab shows, and new sessions use them.

### Model Routers

A Model Router is a model you can pick for an agent, made of several Routes (a provider and a model) in priority order. Each request goes to the first Route that can serve it. For example, a router with DeepSeek V4.1 Flash on OpenCode Go and then on Command Code uses OpenCode Go until its 5-hour or weekly limit is reached, then Command Code, and goes back to OpenCode Go when the limit resets.

Create routers on the **Model Router** tab. Each has a name, an ID that cannot be changed later, and Routes that you switch on or off, reorder, and give a reasoning level. The model picker lists routers first, as "Name (Router)". Check **Hide this Router's Routes from the model picker** to list the router without its Routes as models of their own; they still serve the router, and an agent already using one keeps it.

- **When it switches**: when a Route reports a used-up quota or credit, when its provider's usage reading shows a reached limit, or when a temporary failure, such as a rate limit or a server error, outlasts the Route's retry policy. An authentication error is shown to you instead.
- **How long a Route rests**: until the limit resets, when the provider reports it or its usage can be read (OpenCode Go, Command Code, Experiential Labs, Fireworks Nexus, Mistral, Mistral Vibe, and Vercel Token Pass). Otherwise 10 minutes after a used-up quota, and 1 minute after a temporary failure. What one agent learns applies to every agent.
- **Going back**: when a Route above the serving one recovers, the agent goes back to it at its next request, or, if you choose, at its next turn.
- **When every Route rests**: the request waits for the first one to recover. Stop the agent to cancel the wait.
- **Reasoning level**: **Router Default** gives each Route the level set for it on the tab. A level you pick goes to each Route that takes it; the others get their own level.
- **What you see**: the timeline notes each switch and wait, a pill above the composer shows the Route serving the agent, the context-window popup shows the active Route's provider quota, and the turn details show the Route that answered.

The router reports the context window and image support of its first Route. A conversation too long for another Route, or with images that Route does not take, skips it.

### External MCP clients

Paseo's external MCP server can start and message Paseo Harness agents like any other Paseo provider. Call `create_agent` with a model from the **Models** tab as `provider` (for example `paseo-harness/deepseek-official/deepseek-flash`) and a mode in `settings.modeId`. `send_agent_prompt`, durable subscriptions, and completion notifications work as they do for other Paseo providers.

### Harness profiles

A Harness profile is a set of dsh plugins, a system prompt, Skills, and environment variables that an agent runs with. **default** is always there; add others on the **Harness profiles** tab.

- **Choosing one**: the **Harness profile** control in the composer, beside the mode. An agent keeps the profile it was created with. Under **Default profile by project**, set the profile that new agents of a project get when none is chosen, also from the CLI and schedules. A project without one uses **default**.
- **Global** is what every profile shares. A dsh plugin added there is on in every profile. Model providers, Model Routers, API keys, Memory, and the built-in tools are always shared.
- **System prompt**: a profile keeps Global's text, adds to it, or replaces it, separately for the text before and after dsh's own guidance.
- **Subagents** run in their parent's profile, and the agent can pick another one for each. Give a profile a description, because the agent chooses by it.
- **Environment variables** are set for the profile's agents, for plugins and Skills that read them. They are saved as plain text, so keep API keys out of them.
- **Deleting a profile** removes its plugins and settings. Agents that used it open in **default** and say so in the timeline.

Agents and settings from versions before Harness profiles carry over: the settings are in Global, and the agents run in **default**.

### dsh plugins and Skills

**Add…** on the **Harness profiles** tab takes an npm package, a Git repository (`owner/repo` or a URL), a tarball, or a folder on the daemon's computer, for Global or for one profile. For a repository or a folder, it lists the dsh plugins and Skills inside, and you choose which to add.

- **Plugins** from a repository stay at the commit you added until you update them. **Check for updates** looks for newer versions when you press it. **Settings** edits a plugin's settings as YAML, which the plugin checks when you save.
- **Running agents** get plugins you add, change, or remove right away. An update is used the next time an agent's dsh process starts.
- **Before anything unusual** you are asked: when packages want to run install scripts, and when a plugin does not support this version of dsh. The second approval is for that version of the plugin on that version of dsh.
- **In Read only**, tools from added plugins ask before they run. In the other modes, they follow the mode as MCP tools do.
- **Skills** are installed with the [`skills`](https://github.com/vercel-labs/skills) CLI into the Harness Home, and are switched on or off for Global and for each profile. A Skill from a folder is linked, so your edits apply. The Skills in your `~/.agents/skills` are listed too, and can be switched off by profile.

> [!WARNING]
> dsh plugins and their install scripts run with your account's rights, outside dsh's sandbox. Add only plugins you trust.

### Built-in tools

The **Built-in tools** tab sets dsh's own tools: the shell's timeout and output limit, parallel tool calls, web search and fetch, subagent depth and count, the round limit of goals, and the session log upload.

### Global instructions

**Global AGENTS.md**, under **Global** on the **Harness profiles** tab, edits the Harness Home's `AGENTS.md`, the instructions dsh loads for every paseo-harness agent alongside `~/.agents/AGENTS.md` and each project's own `AGENTS.md` files. Saving writes the file as plain Markdown in the Harness Home, and agents use the change from their next request; new and resumed sessions load it as their baseline. Saving empty text removes the file. A file must fit in dsh's 65,536-byte user-global instruction budget. Paseo's **Settings → Tools & prompts → System prompt** and agent profiles remain separate.

### Web search and fetch

`web_search` and `web_fetch` work without an API key. They ask a list of web providers in order, and when one fails, finds nothing, or reports a limit, the next one takes over. The answer names the provider that served it and the ones it skipped.

- **Without a key**: Exa, Parallel, Keenable, and Firecrawl search. **Direct fetch**, which fetches from your own machine, Jina Reader, Exa, Parallel, Firecrawl, and Keenable fetch.
- **With a key**: TinyFish (TinySearch and TinyFetch), Tavily, Brave Search (search only), and the keyed APIs of Exa, Parallel, Firecrawl, Keenable, and Jina. Enter keys in the **Web search and fetch** dialog; environment variables and `.env` files do not supply web provider keys. A provider whose key is missing is skipped.
- **DeepSeek's** search and fetch services are in the lists, switched off. They use the DeepSeek API key from the **Models** tab.

The dialog switches each provider on or off, orders the search list and the fetch list, and sets the time limits. Pages on your machine or local network, such as `localhost` and `192.168.x.x`, are fetched only by Direct fetch.

> [!NOTE]
> The web search and fetch providers chosen in earlier versions are not carried over: every profile starts from the default lists.

### Environment variables

Provider API keys and web provider keys are not read from the daemon's environment; set them on the settings screen. Set these in the daemon's environment and restart the daemon:

| Variable | Effect |
| --- | --- |
| `PASEO_HARNESS_NODE` and `PASEO_HARNESS_DSH` | Absolute paths to a Node.js executable that dsh supports (24.22.3+ or 26.13.1+) and to dsh's `lib/bin.js`, used instead of the plugin's own runtime. Set both. |
| `PASEO_HARNESS_TOOLS` | An absolute path to a directory whose `node_modules` has pnpm and `skills`, for managing dsh plugins and Skills when `PASEO_HARNESS_NODE` and `PASEO_HARNESS_DSH` are set. |
| `PASEO_HARNESS_HOME` | An absolute path for the plugin's dsh home. |

## Data and privacy

- **Setup** downloads Node.js 24.22.3 from nodejs.org and checks it against a pinned SHA-256. It then installs dsh 0.4.0-rc.2 and its dependencies, pnpm 11.29.1, and `skills` 1.13.1 from registry.npmjs.org with the lockfiles shipped in the plugin, so every package is fixed by version and integrity.
- **dsh plugins and Skills** you add are downloaded from where you point to: the npm registry, the Git repository, or the tarball's address. The `skills` CLI fetches some GitHub repositories through skills.sh. Its usage reporting is turned off. Updates are looked up only when you choose **Check for updates**.
- **Workspace files** created by dsh's `write` and `apply_patch` tools use the host's umask (usually `0644`). To keep them private, run the daemon with `umask 077` or put workspaces in a private directory. The Harness Home's auto memory and Global instructions keep their own `0600` / `0700` modes.
- **Prompts**, the conversation, files the agent reads, and tool results go to the provider of the selected model, through that provider's proxy when one is set.
- **Web search and fetch** send search queries, and URLs that Direct fetch cannot serve, to the switched-on providers in order until one answers. By default these are Exa, Parallel, Keenable, and Firecrawl for searches, and Jina, Exa, Parallel, Firecrawl, and Keenable for fetches, all without a key, followed by the keyed providers you have keys for. Keenable logs and stores the queries and URLs it receives without a key. URLs on your machine or local network go only to Direct fetch. Requests identify themselves as `paseo-harness`.
- **Usage readings** call the provider's usage API with the stored key: a few seconds after each response while a session uses it, right after a Model Router's request to the provider fails for a quota or rate limit, and otherwise every 10 minutes.
- **Local data** stays in `~/.local/share/paseo-harness` (or `%LOCALAPPDATA%\paseo-harness` on Windows): the runtime, and a dsh home with the profiles, credentials, and sessions.
- **Auto memory** is stored as plain Markdown files in the Harness Home's `memory/` directory (mode `0700` directories, `0600` files), keyed by the project's canonical root or a workspace's folder path, and is included in prompts and session logs when the agent reads it. Auto-save memories sends the recent completed turns and existing memory contents as an extra request to the selected model Route, and retries a failed range with the next completed turn before discarding it. Likely secrets such as API keys and private keys are refused by the memory store. Memory is not sent anywhere else and is never uploaded separately from the session.
- **Global instructions** are the Harness Home's `AGENTS.md`, a plain Markdown file edited on the **Harness profiles** tab. They are included in every agent's prompts and session logs alongside the shared `~/.agents/AGENTS.md` and the project's `AGENTS.md`.

> [!IMPORTANT]
> **Upload Session Log when using the official model API** is off by default: the session log is not sent to the official DeepSeek API unless you turn the switch on in the **Built-in tools** tab to help improve DeepSeek's models. dsh's telemetry uploads a session's log only when you send feedback with `/feedback`; a non-empty `DSH_TELEMETRY_DISABLED` in the daemon's environment turns it off.

## Limitations

- dsh's agent-team tools and forked subagents are not available, because they need dsh's in-process subagents, which Paseo cannot track.
- Rewinding restores the conversation, not files. A message sent as a dsh command, such as `/goal`, cannot be rewound.
- Cost is not shown, because dsh does not compute it. Token counts, cache rate, and context use are.
- Goal actions, job output, and the trajectory need the agent's session to be running. Send the agent a message to start it.
- Auto memory is local to one machine's Harness Home: importing Claude Code memories, team or cloud sync, automatic consolidation, and subagent-specific memory are not available. The Memory panel requires an agent Paseo still knows, and child agents do not use auto memory.

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md) for how the plugin works, building and testing, and releasing.
