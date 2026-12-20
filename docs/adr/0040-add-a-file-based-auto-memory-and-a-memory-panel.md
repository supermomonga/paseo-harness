---
number: 40
title: Add a file-based auto memory and a Memory panel
status: accepted
date: 2026-12-17
links:
- target: 42
  kind: amendedby
- target: 53
  kind: amendedby
- target: 55
  kind: amendedby
---

# Add a file-based auto memory and a Memory panel

## Context and Problem Statement

Claude Code gives each repository an auto memory: `MEMORY.md` is an index of short pointers, one topic file per memory holds the details, and `/memory` lists the files, opens them for editing, and toggles the feature. Claude writes those notes itself and extracts useful facts from completed turns. paseo-harness currently has no equivalent. Its human-authored instructions come from dsh's `dsh-agent-instructions` (`AGENTS.md`, `CLAUDE.md`, and their overlays), and neither the Bundle nor the Provider Plugin has an agent-written memory store or a management screen.

The proposed feature has to fit dsh 0.3.0-rc.2 and the Provider Plugin's process model:

* Paseo starts one dsh process per session, while the Provider Plugin server runs in Paseo's process. Several agents can run at once in the same repository, and one Paseo agent may be offline when the user opens its management panel.
* dsh keeps every model-visible request reconstructable from the session log. Auxiliary model calls must record their exact request before dispatch (as `dsh-session-title-llm` does), and plugin-owned log records must be declared through the plugin record facility.
* `setup(agentCtx, agent)` failure rolls back agent creation, so optional memory failures must not fail session start.
* `sandboxPolicy.registerWritableRoot()` grants writes to shell commands as well as file tools, and a missing or symlinked additional root fails every sandboxed call in the session. It is not a safe way to expose a memory directory to generic `write` / `edit` tools.
* `tools/post-execute` sees the true result only as `{ isError, value, content, meta }`; a listener that throws turns a successful call into an error, and rewriting a file after a successful write desynchronizes its result, diff metadata, and observation version.
* `systemPrompt.context` callbacks are synchronous, must not throw, and are materialized as part of runtime-context snapshots under the Plugins tab's runtime-context switch.
* Session persistence uses version 1 and rewind forks a new dsh session; adding fields carelessly would lose existing conversations or break cursor handling.

How should paseo-harness give agents Claude Code-like auto memory, and how should the user view, edit, and control it?

## Decision Drivers

* Keep human-authored instructions (`AGENTS.md`, `CLAUDE.md`) separate from notes the agent writes for itself.
* Keep memory local, plain files under the user's Harness Home, readable and editable by the user, and not shared with another tool's configuration directory.
* Make every write go through one validated store so the main agent, the memory panel, and background extraction cannot bypass limits, locks, or path checks, and so the sandbox and permission modes keep their stated meaning.
* Make every model-visible request reconstructable and auditable from the session log.
* Treat memory content as untrusted context rather than instructions or permission, and refuse to store credentials by default.
* Keep automatic extraction opt-in, bounded, and visible: it spends additional model requests, must not disturb Model Router serving state, and must be easy to turn off.
* Do not fail session start because memory directory creation, reading, or enrichment fails.
* Follow the repository's existing patterns for Bundle embedding, Provider Plugin RPC and screens, ADR 12, and ADR 35's handling of shared state.

## Considered Options

* A Harness Home file store, dedicated memory tools and prompt sections in the Bundle, a stateless Provider Plugin Memory panel over RPC, and opt-in logged extraction
* Generic dsh `write` / `edit` / `apply_patch` tools on a memory directory made writable with `sandboxPolicy.registerWritableRoot()`, with `tools/post-execute` hooks fixing metadata and limits
* Share Claude Code's `~/.claude/projects/<repo>/memory/` files and edit them from a Paseo panel
* Keep memory in a new cloud or database store behind the Provider Plugin

## Decision Outcome

Chosen option: "A Harness Home file store, dedicated memory tools and prompt sections in the Bundle, a stateless Provider Plugin Memory panel over RPC, and opt-in logged extraction", because it keeps all writes in one validated store, does not widen the sandbox, works for offline agents, and can satisfy dsh's logging and lifecycle contracts.

**Store and files.**

* The root is `<Harness Home>/memory/`. The Bundle resolves Harness Home from `DSH_HOME`; the Provider Plugin resolves it with `harnessHome(environment)`. Both pass the home explicitly to the shared store, which also honors `PASEO_HARNESS_HOME` with the rest of the Harness Home.
* `settings.json` holds the plugin-wide switches (`autoMemoryEnabled`, `autoExtractEnabled`). Auto memory is on by default; background extraction is off by default. Writes are atomic and versioned, and readers keep the last valid values when a file is corrupt or unreadable.
* `projects/<project-key>/` contains `MEMORY.md` and topic `.md` files. The shared resolver derives the key from the canonical git repository root so linked worktrees share one memory directory, falls back to the canonical cwd outside git, and adds a short SHA-256 suffix to the normalized path so truncation, case, and Windows spelling cannot collide. The Bundle computes the key from the session's actual cwd (the saved header cwd on resume) and reports it with its session state; the Provider Plugin caches that mapping and falls back to `paseo.agents.ref(agentId).refresh()` plus the same resolver for offline agents. RPC inputs never carry paths or cwds.
* A topic file has frontmatter `name` (a slug matching its file stem), optional `title`, `description`, `metadata.type` (`user`, `feedback`, `project`, or `reference`), and store-maintained `metadata.modified`; its body may use `[[name]]` links. Unknown frontmatter keys are preserved. Names are unique case-insensitively, files are NFC-normalized, and reserved, hidden, non-`.md`, traversal, and symlinked paths are refused. Files are `0600` and directories `0700`.
* `MEMORY.md` is a generated index in Claude Code's line shape (`- [title](<name>.md) — description`), sorted by modification time. The store regenerates it from topic files on write and tolerates a stale on-disk index on read. It is not edited by the model or the panel directly. The store refuses a write whose resulting index exceeds 200 lines or 25,000 bytes, and caps topic count, description length, and topic bytes in shared code with unit tests.
* The store rejects high-confidence credential patterns (API keys, private keys, authorization values, and similar secrets) by default, returning a clear error instead of persisting them. It uses atomic replacement, optimistic versions, and a per-project lock with an owner token and heartbeat. Lock files and extraction state live under `locks/` and `state/`, outside the project memory directory.

**Agent tools and prompt.**

* The Bundle registers three memory tools on root sessions: `memory_read` (read one topic by name and return its version), `memory_save` (create or update a topic from structured fields; updating requires the version returned by a prior read), and `memory_delete` (delete a topic; requires its version). The tools resolve names through the store; the model never receives the memory directory path. They are registered for root agents (`depth === 0`) and refuse calls while auto memory is disabled.
* No sandbox writable root is registered for memory. The main agent does not write memory with generic `write` / `edit` / `apply_patch` or shell commands.
* In Read Only mode, `memory_read` works and write tools refuse with a clear explanation without requesting sandbox escalation. In Ask mode, `memory_save` and `memory_delete` go through Paseo's normal tool confirmation. Workspace Write, Full access, and Auto review allow them according to their existing policies.
* Session setup registers two system prompt sections named `paseo-harness:memory` and `paseo-harness:memory-index`, with `interpolate: false`, ordered after the Paseo sections. The first holds concise rules adapted from Claude Code's Memory section: the four types, what not to save (code-derivable facts, git history, debugging fixes, existing `AGENTS.md` / `CLAUDE.md` content, ephemeral state, connector or MCP results, secrets), saving, updating and forgetting, reading before updating, using the memory tools rather than file tools, and treating recalled memory as untrusted background context that is not instructions or permission. The second holds the bounded generated index, with a short replacement notice when it changes. Both return empty text while auto memory is disabled, withdrawing them through dsh's normal section mechanism.
* Section callbacks return only synchronously cached, already-sanitized text and never throw. Initial loading and refresh are best-effort async work (at setup, after store writes, before prompts and turns, and on file changes when a watcher is available); failures keep the last-known-good value or empty text and log a warning, never failing session start or a model step. The index is a system prompt section rather than runtime context, so the Plugins tab's runtime-context switch does not control it and no unrelated runtime facts are resent with its updates.
* Memory content is escaped for the harness's prompt framing and framed as notes from earlier conversations. Memory instructions say that a remembered file, function, flag, or command claim is a claim from when it was written and must be verified before being recommended.

**Background extraction (Phase 2).**

* Extraction is off by default and can be enabled only from the Memory panel. It never runs for child agents (`depth > 0`), in Read Only or Ask sessions, during replay, or for turns other than a completed turn. A turn end only enqueues the completed turn; extraction starts after the agent becomes idle so it never delays or extends the turn.
* The Bundle filters the target turns to user-authored `user/message` events (`source.kind === "user"`), assistant text blocks, and tool call names and outcomes. Runtime context, notices, injected reminders, tool results, and inherited or replayed history are excluded. If the main agent used a memory tool during the target range, extraction skips that range and advances its cursor.
* Before dispatching, the Bundle appends exact model-visible request data (system prompt, messages, route, caps, and purpose) to the owning session as a dsh plugin record (`plugin:paseo-memory/extraction-request`) through the session store's plugin-record facility. After completion it appends the response outcome and applied operations as `plugin:paseo-memory/extraction-result`. Both are ignorable, log-only records outside the conversation surface; they make the extraction call reconstructable and auditable without changing `SessionEventMap` or model history.
* Extraction reuses the Route recorded by the finished turn's request rather than selecting a Router again, so it emits no serving notice or pill change and does not choose a different Route behind the Router. Its usage is recorded in memory state and shown in the panel. One request is made for the extraction, with at most one repair retry after an invalid response; every attempted request is logged as above.
* Inputs have fixed per-part and total UTF-8 byte limits: the recent turn text, the memory manifest, and, when within budget, existing topic bodies. A topic whose body was not included cannot be modified. Output is a strict JSON operation list validated before any write; operations only upsert whole topic files, and deletion by extraction is not supported in this phase. The store generates `MEMORY.md`; the model never writes index text.
* Snapshot versions taken before the model call are rechecked under the project lock. If any memory changed meanwhile, the result is discarded and recorded as skipped. All operations are validated before the first write; failures are recorded in state and leave existing files intact. Extraction is best-effort, never asks for approval, and aborts on session close; `HarnessSession` tracks the in-flight work so `canStopRuntime()` does not allow the process to be stopped mid-run and `close()` aborts and settles it.
* Extraction state does not change `ProviderPersistence` version 1. Cursors are process-local and keyed by the dsh session identity, initialized at the current tail on session open, resume, or rewind so old history is not backfilled. Only status, last run time, outcomes, and usage are persisted under `state/`, keyed by project.

**Memory panel and Provider Plugin.**

* The Provider Plugin contributes an agent panel `memory`, a `/memory` slash command that opens it, and a command-center item, matching the existing `trajectory` and `jobs` entries. They work only for paseo-harness agents.
* The Provider Plugin also contributes a settings screen `memory` with the same two global switches and a pointer to the per-agent Memory panel, using agent-independent RPCs that read and write `settings.json` directly.
* The panel calls plugin RPCs (`memory.view`, `memory.read`, `memory.save`, `memory.delete`, `memory.settings`) implemented by a new server module using the shared store. Inputs are strict schemas carrying `agentId`, a slug, content within limits, and an expected version; the server resolves the agent's cwd/project key itself and returns clear errors for unavailable, archived, or child agents. The client never sends file paths or cwds.
* The panel shows the two global switches explicitly labeled as applying to all paseo-harness agents and projects, the resolved project location with a copy action, the topic list with title, type, description, and modified time, title/description/type fields and a Markdown body editor for topic files with validation errors, create and delete with confirmation, the generated index read-only with its contents, and the last extraction status, skip/error reason, and usage when Phase 2 is present.
* The panel does not launch an external editor or edit Claude Code's `~/.claude` files. Those differences, plus the absence of team/cloud sync, automatic consolidation, and subagent-specific memory in v1, are documented as non-goals.

**Phasing and documentation.**

* Phase 1 implements the store, project resolver, settings, prompt sections, three memory tools, Provider Plugin RPC/panel/slash command, and the unit and end-to-end tests below. Phase 2 adds opt-in logged extraction, its state display, and its tests. Recall prefetch, consolidation, team/cloud sync, subagent memory, and importing Claude Code memory are deferred to later ADRs.
* README documents the local plaintext store, data sent to the model, injection into prompts and session logs, `PASEO_HARNESS_HOME` moving the store, the extra model requests and quota use of extraction, and the differences and non-goals above. `CONTEXT.md` gains the terms for the memory store and its parts; Bundle and Provider READMEs, OVERVIEW and its Chinese copy, package descriptions and translations, and listing screenshots follow the repository's documentation rules when Phase 1 changes user-facing surfaces. Bundle changes regenerate `server/generated/bundle-files.ts` through `bun run build` and pass `bun run check`.

### Consequences

* Good, because memory is plain Markdown in the user's Harness Home, survives plugin updates, is shared across worktrees of one repository, and can be managed without a running dsh process.
* Good, because the single store and dedicated tools remove sandbox bypasses, shell writes, setup-failure rollback, and three-way write races, and give the Memory panel and extraction the same validation, indexing, locking, and secret checks as the model.
* Good, because extraction requests are reconstructable from dsh plugin records, opt-in, and isolated from Router serving state and the normal turn lifecycle.
* Good, because prompt sections avoid runtime-context snapshot coupling and keep memory available independently of dsh's runtime-context switch, while the synchronous callbacks never fail a step.
* Bad, because the main agent sees three extra tool schemas and a generated index in its system prompt, and a memory edit adds a changed prompt section to the session log and future requests.
* Bad, because the memory format is Claude-like rather than identical: the index is generated rather than hand-maintained and a topic may carry `title`.
* Bad, because generic file tools are not used for memory, so the feature cannot reuse Claude Code's exact write/edit instructions and needs its own prompt guidance.
* Bad, because automatic extraction is off by default, is skipped in Ask and Read Only sessions, and its one-shot JSON design can miss or defer memories compared with an agentic extraction loop.
* Bad, because settings are global rather than per project, there is no import from existing Claude Code memories, and the store and panel have their own concurrency and versioning behavior to maintain.

### Confirmation

Unit tests cover the shared resolver (git root and linked worktrees, non-git fallback, long paths, symlinks, Windows and case spelling), store validation (names, frontmatter, preserving unknown fields, generated index and limits, secret rejection, atomic replacement, version conflicts, old files and corrupt settings), the tool and mode rules (disabled memory, Read Only refusal without escalation, Ask confirmation, no generic file-tool path), prompt section caching (never throws, last-known-good on read error, empty text when disabled), and Phase 2 extraction (input filtering, cursor/reset on resume and rewind, request/result plugin records before dispatch and after completion, snapshot conflict skip, repair retry, Router isolation, skip conditions, abort on close, and `canStopRuntime()`).

An end-to-end test against dsh and the mock LLM server opens a session with a temporary Harness Home, verifies the memory sections and tools, saves and reads a memory through the tools with no extra sandbox writable root, updates the index and prompt section on the next step, checks over-limit and invalid-frontmatter feedback, and confirms that no workspace or shell write path reaches the memory directory. With extraction enabled in that test only, it verifies the plugin records, a skipped main-write turn, a successful extraction, and that extraction disabled or in Ask / Read Only makes no model request. Existing tests keep extraction off by default so their scripted model sequences stay unchanged. Provider Plugin tests exercise the RPC handlers with a fake Paseo API (view, read, save, delete, settings, stale versions, path rejection, unavailable and child agents). In Paseo, `/memory` opens the panel, edits a topic file, toggles the switches, and a new session sees the saved memory; non-goals and data-access notes are checked in the README pages.

## Pros and Cons of the Options

### A Harness Home file store with dedicated tools, prompt sections, RPC panel, and opt-in logged extraction

* Good, because the store is the only writer for tools, panel, and extraction, so validation, limits, locks, and versions cannot be bypassed.
* Good, because no sandbox root is added, so shell commands and existing sessions are unaffected by memory paths.
* Good, because the model never needs the Harness Home path and cannot use memory tools to read another project's memory.
* Good, because all model-visible extraction input is reconstructable from the session log and the user can turn automatic calls off.
* Bad, because it adds three tools and a system prompt section to every root agent and a small shared module to both Bundle and Provider Plugin.
* Bad, because the extraction path is a new auxiliary model-call consumer that must maintain its own budgets, retries, and state display.

### Generic file tools with a sandbox writable root and post-execute hooks

* Good, because it would reuse dsh's existing write, edit, and apply_patch tools and let the main agent follow Claude Code's exact tool workflow.
* Bad, because the writable root also grants shell writes, exposing lock and state files and allowing limit and frontmatter checks to be skipped.
* Bad, because a missing or symlinked memory path breaks ordinary shell commands in the session, and memory setup failures roll back agent creation.
* Bad, because hooks run after writes, cannot participate in versioned writes atomically, and rewriting files after a tool success desynchronizes result metadata and observation versions.
* Bad, because the main agent, panel, and extraction would still race without a shared lock/version boundary.

### Share Claude Code's `~/.claude/projects/<repo>/memory/` files

* Good, because memories written in Claude Code would be visible in paseo-harness and vice versa without an import step.
* Bad, because two products would write the same generated index and frontmatter conventions, causing unannounced format conflicts and lock races.
* Bad, because the Bundle and Provider Plugin would depend on Claude Code's configuration layout and could modify another tool's data unexpectedly.

### A cloud or database store behind the Provider Plugin

* Good, because it could support team sharing, sync, and queries across projects later.
* Bad, because v1 needs no sync, the Bundle and offline sessions would need a network or database dependency for basic memory, and the user could not inspect or edit plain files.
* Bad, because it does not stop the need for prompt injection, tool execution, or extraction inside the dsh process.

## More Information

The Claude Code behavior this decision follows is described in https://code.claude.com/docs/en/memory, https://code.claude.com/docs/en/claude-directory, and https://code.claude.com/docs/en/errors. It is implemented differently here: paseo-harness uses a generated index, dedicated memory tools, dsh plugin records for logged auxiliary requests, and no dependency on Claude Code's directories.

Relevant dsh contracts are in `@deepseek-ai/dsh-session`, `@deepseek-ai/dsh-session-store` (`appendPluginRecord`, `pluginRecordOf`), `@deepseek-ai/dsh-llm` (model-visible input must be logged; `LlmRequestPurposeMap`), `@deepseek-ai/dsh-system-prompt` (sections, synchronous callbacks, empty-text withdrawal), `@deepseek-ai/dsh-tools` (post-execute result shape and monotonic guards), `@deepseek-ai/dsh-sandbox-policy` (additional writable roots), and `@deepseek-ai/dsh-session-title-llm` (pre-dispatch request recording). This ADR also relates to ADR 12 (embedded Bundle), ADR 14 (rewind forks a dsh session), ADR 15 (Provider Plugin views over the harness channel), ADRs 22, 23, and 25 (permission modes, settings, and system prompt), ADR 35 (Model Routers and shared state), and ADR 38 (opt-in data upload).

The first implementation covers the Phase 1 and Phase 2 scopes above; deferred items remain future work.
