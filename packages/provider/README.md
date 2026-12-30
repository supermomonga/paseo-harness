<div align="center">

<img src="https://raw.githubusercontent.com/supermomonga/paseo-harness/main/packages/provider/assets/icon.png" alt="" height="96" />

# Paseo Harness

*The agent harness built for Paseo.*

<img src="https://raw.githubusercontent.com/supermomonga/paseo-harness/main/packages/provider/assets/listing/1-overview.webp" alt="Paseo Harness, the agent harness built for Paseo" width="800" />

</div>

Paseo Harness is a [Paseo](https://paseo.sh) plugin that adds an agent provider made to run inside Paseo. Its agents work through Paseo itself: their steps are Paseo's timeline cards, their subagents are Paseo agents, and their approvals, plans, tools, and usage go through Paseo's own UI. Under the hood, it runs [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (dsh).

- **Every step in Paseo's timeline**: streamed text and reasoning, tool cards with diffs, Paseo's task list, questions, and turn metrics.
- **Child agents are Paseo agents**, archived with their parent.
- **Paseo's tools in every session**: Paseo's MCP servers, including tools from other Paseo plugins.
- **Permission modes and plan mode**, with Paseo's approvals, MCP tool preapproval, and plan review.
- **Follows Paseo's text sizes** for panels, settings, and popovers.
- **Archive checks** for dsh background jobs still running in a workspace's agents and for auto memory saved in projectless workspaces.
- **Auto memory**: agents save durable notes for a project or workspace, `/memory` opens a panel to edit topics, control automatic extraction, and see its attempts, finish reason, usage, and discarded turns, and a card at the bottom of the chat shows when auto-save failed or was skipped by a conflict.
- **Harness profiles**: sets of dsh plugins, a system prompt, Skills, and environment variables, picked for each agent or set as a project's default, with a **Global** set that every profile shares.
- **Global instructions**: edit the Harness Home's `AGENTS.md`, which every agent receives alongside each project's `AGENTS.md`, on the **Harness profiles** tab.
- **Any model provider**: DeepSeek's API, dsh's provider catalog, Command Code, Experiential Labs, Fireworks Nexus, Mistral Vibe, Sakura AI Engine, Vercel Token Pass, RouterPlus Pass, or any compatible endpoint.
- **Plan limits at a glance** in Paseo's Usage view and the context-window popup for the current model's provider.
- **One-click setup** of its own pinned Node.js, dsh, pnpm, and `skills`.

## Installation

Install it from [Paseo's plugin gallery](https://paseo.sh/plugins/supermomonga/paseo-harness), or with its registry name (Paseo 0.22.0 or later):

```sh
paseo plugin add supermomonga/paseo-harness
```

<details>
<summary>Other methods</summary>

Install from npm (needs `npm` on the daemon's `PATH`):

```sh
paseo plugin add npm:@supermomonga/paseo-harness-provider
```

Install from the GitHub repository (needs `git` on the daemon's `PATH`):

```sh
paseo plugin add github:supermomonga/paseo-harness:packages/provider
```

</details>

Allow the plugin when the app asks once per host before running a plugin's code. Then open **Settings → Plugins → Paseo Harness**, choose **Install** on the **Runtime** tab, and add a model provider on the **Models** tab. Keys are saved in the plugin's credentials file; environment variables and `.env` files are not used for provider keys. [`OVERVIEW.md`](OVERVIEW.md) describes what the plugin downloads and where data goes, and the [repository's README](https://github.com/supermomonga/paseo-harness#readme) covers modes and settings.
