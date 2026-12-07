# paseo-harness

Run [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (dsh) as a Paseo-dedicated coding agent.

![Paseo Harness, the agent harness built for Paseo](packages/provider/assets/listing/1-overview.webp)

This repository holds two packages that share one version number:

| Package | What it is |
| --- | --- |
| [`@supermomonga/paseo-harness-provider`](packages/provider) | The Paseo **Provider Plugin**, published on npm. It registers the `paseo-harness` Provider, installs and manages its own Node.js and dsh, and runs one dsh process per Paseo session. Its `server/protocol.ts` defines the messages it exchanges with the Bundle over stdio. |
| [`@supermomonga/paseo-harness-bundle`](packages/bundle) | The dsh **Bundle**. It turns dsh into a Paseo-dedicated harness: it speaks Paseo's provider protocol directly and replaces dsh's in-process subagents with Paseo child agents. It is not published on its own: the Provider Plugin carries a built copy (ADR 12). |

The design is recorded in [`docs/adr`](docs/adr) and the vocabulary in [`CONTEXT.md`](CONTEXT.md).

## How it works

- Paseo talks to the Provider Plugin through its provider protocol. For every session, the Provider Plugin starts `dsh --profile paseo-harness` with its own Node.js and its own `DSH_HOME` (the **Harness Home**), and relays messages over stdio (ADR 2, ADR 10).
- The Bundle maps dsh onto Paseo: token-by-token text and reasoning, typed tool cards (shell, read, edit, write, search, fetch, subagent, plan), todos, usage, turn metrics, approvals, questions, plan review, slash commands for dsh skills and commands, images, and structured output.
- Paseo's MCP servers (including tools from other Paseo plugins, such as mail or canvas) are connected to every session (ADR 3).
- dsh's `subagent`, `send_message`, `interrupt_agent`, `list_agents`, and `wait_agent` keep their names and parameters, but each subagent is a **Paseo child agent** on the `paseo-harness` Provider, visible in Paseo. `subagent` also takes a `mode`. Children are archived with their parent (ADR 4, ADR 6, ADR 9). Children on other Providers are created with Paseo's own agent tools.
- dsh's `workflow` tool runs its children as Paseo child agents too, through the Bundle's `paseo` subagent provider, including children with an output schema.
- dsh's goal, background jobs, and trajectory appear in the plugin's own composer pills and panels, and "Rewind to this message" forks the dsh session (ADR 14, ADR 15).
- The profile refuses to start outside Paseo.

## Setup

1. Install the plugin in Paseo 0.18.1 or later, from Paseo's plugin gallery or by package name, then open **Settings → Plugins → Paseo Harness**:

   ```sh
   paseo plugin add npm:@supermomonga/paseo-harness-provider
   ```

2. On **Runtime**, choose **Install**. The plugin downloads Node.js 24.22.3 from nodejs.org and checks it against a pinned SHA-256, then installs dsh 0.2.2-rc.5 and its dependencies from the npm registry with `npm ci` and the lockfile in [`packages/provider/runtime/dsh`](packages/provider/runtime/dsh), so every package is fixed by version and integrity (about 1.3 GB on disk; ADR 29). Last, it writes the Harness Profile. Nothing outside the plugin's data directory changes. Paseo's provider page offers the same install as **Update**, and shows it when a plugin release pins another runtime. The runtime is pinned for macOS (arm64, x64), Linux (x64, arm64), and Windows (x64, arm64), and has been tested on Linux x64 so far.
3. On **Models**, enter an API key for DeepSeek or add another provider (see below). dsh stores keys in the Harness Home's credentials file; the plugin never stores or shows them.
4. Create an agent with the **Paseo Harness** Provider.

Data lives under `$XDG_DATA_HOME/paseo-harness` (default `~/.local/share/paseo-harness`, or `%LOCALAPPDATA%\paseo-harness` on Windows):

- `runtimes/` — the Managed Runtime (Node.js and dsh).
- `home/` — the Harness Home: the `paseo-harness` profile, Routes, credentials, and dsh sessions. Your own `~/.dsh` is never read or written.

### Modes and plan mode

Each mode selects one of dsh's permission presets (ADR 16). The modes carry dsh Web's names and order, with this harness's Ask added after Workspace Write (ADR 22).

| Mode | dsh permission preset | Asks before |
| --- | --- | --- |
| Read Only | read-only | anything beyond reading, such as editing files |
| Workspace Write (default) | workspace-write | leaving the sandbox only |
| Ask | workspace-write | editing files, running commands, MCP tools, and leaving the sandbox |
| Full access | danger-full-access | nothing (unattended) |
| Auto review | auto (experimental) | calls that the model's review rejects; there is no sandbox |

In Read Only and Workspace Write, dsh refuses what the sandbox does not allow; the agent may then ask to retry it with wider access, and that request comes to you as an approval. Agents saved with the former Auto mode open in Workspace Write.

**Auto review** is dsh's experimental `@deepseek-ai/dsh-experimental-auto-review`: before each tool call, the agent's current model reviews it. Allowed calls run with full access; a rejected call comes to you as an approval that shows the review's reason. It can allow unsafe calls or block useful ones, and each review spends tokens.

In the Ask mode, approvals offer **Allow once**, **Allow for this session** (remembered per exact command for shells, per tool otherwise, and kept across restarts), and **Deny**.

**Plan** is a separate toggle in the composer, as plan mode is in dsh (ADR 13). With it on, the agent explores and writes a plan, then asks you to approve it; approving turns the toggle off and the agent carries out the plan in the same mode. Plan mode does not change the sandbox or approvals: in Ask mode the agent still asks before running commands while it plans.

### Goals, background jobs, and the trajectory

- **Goal**: `/goal <objective>` (dsh's command) sets a goal that dsh pursues over several rounds. A **Goal** pill above the composer shows its state and rounds; its popover pauses, resumes, edits, completes, or clears the goal. A goal stops after 256 rounds unless you change the limit under **Goal** on the plugin's **Plugins** settings tab; agents started after a change use it (ADR 21, ADR 23).
- **Background jobs**: while the agent runs background jobs, a **jobs** pill appears. It opens the **Background jobs** panel, which lists the session's jobs, follows their output, and stops a running job. `/jobs` or the Command Center opens the panel at any time.
- **Trajectory**: `/trajectory` or the Command Center opens dsh's trajectory view: every system prompt, user message, injected context, model request, and tool call, grouped by turn, with durations, time to first token, tokens, and cache use. Selecting a row shows its reasoning, response, arguments, and result, or the raw events.
- **Tasks**: dsh's `todo_write` list appears in Paseo's built-in Tasks pill. As in dsh, the list clears when the next turn starts.
- **Rewind**: "Rewind to this message" on a user message rewinds the conversation to before it and puts the message back in the composer. The Bundle forks the dsh session at that point; the earlier session stays in the Harness Home. Files are not restored.

### Models and Routes

Paseo lists dsh's Routes as models, as `<dsh provider>/<model>`, and reasoning efforts as thinking options.

The **Models** tab works like the Models page of dsh's Web app (ADR 17):

- Every configured provider is listed with the state of its API key. **Edit** opens a dialog that sets or clears the key, and under **Customized settings** the base URL, the retry policy, and the model list (ID, display name, context window, max output tokens, input types, and, for custom APIs, display name, API protocol, and reasoning levels). **Fetch available models** asks the provider which models it serves.
- **Add provider** opens a dialog that adds a provider from pi-ai's built-in catalog (OpenAI, Anthropic, OpenRouter, Groq, and others) or a **custom model API**: a relay, a self-hosted server, or any OpenAI-, Anthropic-, or Gemini-compatible endpoint.
- **Delete** removes a provider you added, and its stored key.
- **Proxy**: under **Customized settings**, a provider can have its own HTTP or HTTPS proxy, such as `http://user:password@proxy.example:8080`. Only that provider's requests, including its usage readings, go through it; everything else follows dsh's `HTTPS_PROXY` and the like. The URL is kept in dsh's credentials file and shown with its password hidden. For the official DeepSeek route, every request to its API host goes through it. SOCKS is not supported. Agents started after a change use it (ADR 26).
- The official DeepSeek route is built into dsh and always loaded, but it serves nothing without a key, so the tab lists it only once it has a key (or customized settings). Until then **Add provider** offers it, and adding it means entering the key. Deleting it removes its stored key and returns its settings to the defaults.

- **Command Code** (GOAT, Pro, Max, and Team plans) is bundled as the `commandcode` route (ADR 19). Its models come from Command Code's own catalog, each with its protocol (Claude over Anthropic Messages, the rest over Chat Completions), input types, and reasoning levels. Store the key on the tab or export `COMMANDCODE_API_KEY`. Two settings decide zero data retention: send `x-cmd-zdr: 1` to models that support it (on by default), and list only those models (off by default). Paseo lists only the models your plan includes; choose models in the dialog to list just those, in your order (ADR 20). A model left out of the list still answers an agent that already uses it.
- **Experiential Labs** is bundled as the `explabs` route (ADR 27). Store the key (`xpl_…`) on the tab or export `EXPLABS_API_KEY`. Its models are the ones the key may call, Claude over Anthropic Messages and the rest over Chat Completions, each with its reasoning levels; choose models in the dialog to list just those.
- **Subscription usage**: for OpenCode Go, Command Code, and Experiential Labs, the tab shows how much of the 5-hour, weekly, and monthly limits is used, and Paseo's usage display lists it. paseo-harness reads the provider's usage API with the key dsh stores: a few seconds after each response while a session uses it, and otherwise every 10 minutes (changeable in the provider's dialog) (ADR 18). Command Code also reports its plan and remaining credits; Experiential Labs its plan, remaining credits, daily and billing-cycle allowances, and each included model's token windows.

dsh validates each change and writes it into `<Harness Home>/profiles/paseo-harness/cordis.patch.yml`, keeping comments; values it rewrites may change formatting. A save is refused when the file changed after the tab loaded it. Sessions started after a change use it. Request headers and other fields the tab does not show are still edited in that file; the tab shows its full path with a **Copy path** button.

### Built-in dsh plugins

The **Plugins** tab configures dsh's own plugins as dsh Web's Plugins page does (ADR 23). Each row opens a dialog; a field left empty uses the default, and agents started after a save use the new values.

- **Shell**: how long one command may run, and how much output each stream keeps before the rest goes to a temporary file.
- **Agent loop**: how many parallel-safe tool calls run at once within one step.
- **Web search and fetch**: the search provider (Automatic follows the conversation's model), the fetch provider, and how many results DeepSeek Search API returns. Every provider except Direct fetch needs a DeepSeek API key (or a signed-in DeepSeek account); without one, dsh gives agents no `web_search` (and, with DeepSeek Fetch API, no `web_fetch`) rather than an error. The row and the dialog warn when that happens (ADR 24).
- **Subagent**: how deep `subagent` children may nest (0 turns them off) and how many may run at once under one main agent, across all levels. paseo-harness's Paseo children follow these settings.
- **Goal**: the round limit of new goals (ADR 21).
- **System prompt**: the persona text before and after dsh's own guidance (templates that may use `{{model}}` and `{{provider}}`; the default prefix says the agent runs inside Paseo), and whether the prompt opens with "You are an AI agent powered by DeepSeek Harness." and includes runtime context. A template dsh would refuse cannot be saved. dsh's guidance and the tool descriptions are fixed. Paseo's own Settings → Tools & prompts → System prompt and agent profiles also reach paseo-harness agents, as "Instructions from Paseo" (ADR 25).
- **Upload Session Log when using the official model API**: dsh sends the session log with requests to the official DeepSeek API, to help improve DeepSeek's models. It is on by default, as in dsh.

### Environment overrides

Set these in the daemon's environment and restart the daemon:

- `PASEO_HARNESS_NODE` and `PASEO_HARNESS_DSH` (together): absolute paths to a Node.js 24.9+ executable and to dsh's `lib/bin.js`, instead of the Managed Runtime.
- `PASEO_HARNESS_HOME`: an absolute path for the Harness Home.

## Limitations in v1

- dsh's agent-team tools and `subagent_fork` are disabled, because they need dsh's in-process subagents, which Paseo cannot track.
- Rewind restores the conversation only, not files. A message sent as a dsh command (such as `/goal`) cannot be rewound and does not reappear when Paseo replays the history.
- Goal actions, job output, and the trajectory need the agent's session to be running; send the agent a message to start it.
- Cost is not shown: dsh does not compute it. Token counts, cache rate, and context usage are.
- The DeepSeek balance on Paseo's usage screen is shown for the DeepSeek API key in the Harness Home.
- dsh's own defaults from `@deepseek-ai/dsh-base` apply, including its telemetry and session-log settings.

## Development

Tools come from [`mise.toml`](mise.toml) (Bun, Node.js 24, and dsh 0.2.2-rc.5).

```sh
bun install
bun run build      # the Bundle, then the files embedded into the Provider Plugin
bun run check      # build, embed checks, typecheck, unit and end-to-end tests
bun run lock:dsh   # re-resolve the Managed Runtime's dsh lock after changing the pinned dsh
```

The end-to-end tests start the real dsh with the embedded Bundle in a throwaway Harness Home, against dsh's mock LLM server. After changing the Bundle, run `bun run build`; the Provider Plugin carries a generated copy of it (ADR 12), and refreshes the Harness Profile from it before the next session when the copy changes (ADR 30). To try the plugin in a local Paseo, install `packages/provider` by path and reload it after each change.

To change the pinned dsh, edit `MANAGED_DSH_VERSION` in `packages/provider/server/runtime/pins.ts`, run `bun run lock:dsh`, and review the new lock. `lock:dsh` asks the npm registry for package metadata only; it installs nothing and runs no scripts.

### Releasing

The Provider Plugin is published on npm as `@supermomonga/paseo-harness-provider`. Once [Paseo's plugin registry](https://paseo.sh/plugins) lists it, the registry opens an update pull request for each npm release.

Run the **Version Bump** workflow from `main`, with `patch`, `minor`, `major`, or an explicit version. It sets the version of both packages, rebuilds the embedded Bundle, and opens a `release/v<version>` pull request. Merge it once CI passes, and the **Release** workflow tags the version, publishes the Provider Plugin to npm with trusted publishing, and creates a GitHub release.

> [!IMPORTANT]
> The Release workflow publishes only when the version in `packages/provider/package.json` changes. Don't change the version outside the Version Bump pull request.

<details>
<summary>First release to npm</summary>

npm trusted publishing can only be set up for a package that already exists on npm. For the first release only, run these commands in order on your own machine. npm two-factor authentication uses a passkey, so you approve each one in the browser.

```bash
cd packages/provider
npm publish
npx -y npm@^11.10.0 trust github @supermomonga/paseo-harness-provider --file release.yml --repo supermomonga/paseo-harness --allow-publish -y
```

`npm trust` needs npm 11.10 or later, newer than the npm of the Node.js 24 that mise may have installed; `npx` runs a newer npm for that command only. It also needs the package to exist on npm, so run it after `npm publish` succeeds.

The Version Bump workflow opens its pull request as a GitHub App, so that CI runs on it. Set the App's client ID as the repository variable `RELEASE_APP_CLIENT_ID` and its private key as the secret `RELEASE_APP_PRIVATE_KEY`; the App needs read and write access to contents and pull requests.

Then submit the package with the [registry's submission form](https://github.com/getpaseo/plugins/issues/new?template=submit-plugin.yml). Later releases only need the Version Bump pull request.

</details>

## License

MIT
