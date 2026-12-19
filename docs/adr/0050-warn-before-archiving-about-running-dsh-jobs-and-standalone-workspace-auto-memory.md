---
number: 50
title: Warn before archiving about running dsh background jobs and standalone workspace auto memory
status: accepted
date: 2026-12-20
---

# Warn before archiving about running dsh background jobs and standalone workspace auto memory

## Context and Problem Statement

Paseo 0.22.0 adds standalone workspaces without a project, safer archive checks with a
`workspace.archive.before` plugin hook, and an external MCP server. It also removes `notifyOnFinish`
from `create_agent` and `send_agent_prompt` in favor of durable agent subscriptions. The plugin's
`PluginWorkspaceSnapshot` and `PluginHookWorkspace` project fields are now nullable for workspaces
with no project.

Paseo's built-in archive check warns about agents with a running turn, uncommitted worktree
changes, and a non-empty projectless workspace folder. It does not know about dsh background jobs
that keep running after an agent's turn ends, nor about auto memory saved for a projectless
workspace whose Paseo-managed folder archive deletes. Paseo Harness should warn about those states
before the archive without repeating Paseo's warnings. It also needs to confirm that removing
`notifyOnFinish` leaves child completion notices intact and decide how projectless workspaces affect
auto memory.

## Decision Drivers

* Warn about state that archiving interrupts or makes unreachable, using Paseo's own confirmation
  instead of adding a separate prompt.
* Keep warnings narrow: skip agents Paseo already reports as running, project-backed workspaces,
  external projectless directories, and workspaces without saved memory topics.
* Keep the check side-effect free because Paseo also runs it for archive previews, skips it on
  `force: true`, and converts a throw, invalid result, or timeout into an overridable
  `check_failed` warning.
* Preserve auto memory and child-agent completion behavior across Paseo 0.22.0.
* Raise `requirements.paseo` to `>=0.22.0` because the plugin now registers the new hook.
* Do not implement ACP-only or deferred plugin APIs (`createSessionObserver`, `toolCallTimeline`,
  `AgentChat`, `HtmlFrame`) or External MCP features that Paseo already provides.

## Considered Options

* Register `workspace.archive.before` to warn about running dsh background jobs and orphaned
  projectless-workspace auto memory; raise the minimum Paseo version; keep child notifications
  backed by the existing SDK flow.
* Persist the auto memory `projectKey` in workspace metadata and move or retain memory around a
  managed folder removal instead of warning.
* Keep `requirements.paseo` at `>=0.20.0` and skip the new hook.
* Add plugin-side work for External MCP, ACP attachments, or other 0.22 plugin APIs.

## Decision Outcome

Chosen option: "Register `workspace.archive.before` to warn about running dsh background jobs and
orphaned projectless-workspace auto memory; raise the minimum Paseo version; keep child
notifications backed by the existing SDK flow", because it uses Paseo's archive confirmation for
the two Paseo Harness-specific states that would otherwise be lost or killed, while leaving unrelated
Paseo 0.22.0 features to Paseo itself.

* **Running dsh background jobs.** The Provider Plugin's `AgentStateStore` holds each live
  paseo-harness session's latest jobs. When any live state reports a `running` or `stopping` job,
  the hook lists the workspace's agents through Paseo (including background agents, excluding
  archived ones) and reports one warning per matching paseo-harness agent whose Paseo status is not
  `running`. Paseo's built-in `agents.running` check already covers a running turn, so skipping
  those agents avoids duplicate warnings. The warning carries the code
  `paseo-harness.background-jobs`, names the agent by title or ID, and says archiving will stop its
  jobs.
* **Projectless workspace auto memory.** Auto memory is keyed by the canonical git root or, outside
  git, the canonical working directory. A projectless workspace created by Paseo uses
  `<paseoHome>/workspaces/<workspaceId>` as its working directory, and archiving deletes that managed
  folder. The hook warns when `projectId` is `null`, the workspace directory has Paseo's exact
  `<...>/workspaces/<workspaceId>` shape, and the resolved memory project has at least one topic.
  The warning carries the code `paseo-harness.orphaned-memory` and explains that the memory files
  stay in the Harness Home under that path and become available again when the workspace is
  restored and the folder is recreated. Project workspaces, external projectless directories, and
  workspaces with no saved topics get no warning. The plugin does not write a `projectKey` to
  workspace metadata because archive checks must not change state and the folder path already
  determines the key.
* **Archive check contract.** The handler only reads state and memory files, forwards the hook's
  `signal` to Paseo's agent list call, and returns `undefined` when there are no warnings. It lets
  errors propagate so Paseo reports them as `check_failed` warnings. Paseo itself skips the hook
  for `force: true` and turns a timeout into the same overridable warning. The warning logic is
  split into pure functions in `server/workspace-archive.ts` with unit tests, plus handler tests
  using a fake Paseo API and temporary Harness Home.
* **`notifyOnFinish` removal.** No code in this repository calls `notifyOnFinish`. `ChildAgents`
  creates Paseo children with the SDK's `agents.create` and waits with `waitForFinish`, then
  delivers its own completion notice through the harness channel, so Paseo's MCP subscription
  change does not affect it. For dsh agents using Paseo's MCP tools, `create_agent` subscribes an
  attached child by default and `send_agent_prompt` is subscription-neutral, so completion notices
  still arrive once. The Bundle prompt explains those defaults and points detached or top-level
  children to `subscribe_agent`.
* **Projectless workspaces.** The client's only project field read is the panel title's
  `workspace.projectDisplayName ?? workspace.name`, which already handles `null`. README and
  OVERVIEW describe auto memory as per project or workspace and explain the managed-folder
  behavior.
* **External MCP.** Paseo's external MCP server uses the normal provider registration and agent
  tools, so no plugin code is added. The README shows how to create a Paseo Harness agent from an
  external MCP client.
* `requirements.paseo` rises to `>=0.22.0`; README, package README, OVERVIEW, and its zh-CN copy
  state the new minimum and describe the archive warnings and workspace memory behavior. Package
  versions and releases stay untouched.

### Consequences

* Good, because archiving warns before killing dsh background jobs that Paseo does not track and
  before leaving standalone workspace auto memory tied to a deleted folder.
* Good, because Paseo's own archive confirmation carries the warnings, skips them with `force: true`,
  and still lets users override a broken check.
* Good, because child completion notices stay single and the prompt matches Paseo 0.22.0's durable
  subscription semantics.
* Bad, because the managed-folder check infers Paseo ownership from the exact
  `workspaces/<workspaceId>` path shape because the hook payload does not expose
  `isPaseoOwnedDirectory`.
* Bad, because the plugin no longer loads on Paseo 0.20.x or 0.21.x, including older apps.

### Confirmation

Provider unit tests cover managed-folder detection, background-job filtering (live, provider,
workspace, agent status, running/stopping, title fallback, and plural wording), orphaned-memory
conditions, and the handler's agent lookup, signal forwarding, memory reading, and error
propagation. Bundle tests cover the Paseo 0.22.0 agent-tool subscription guidance, and existing
`ChildAgents` tests keep the single completion notice behavior. `mise exec -- bun run check` builds
the embedded Bundle and runs typecheck and all tests.

## Pros and Cons of the Options

### Warn through `workspace.archive.before` and keep existing child notifications

* Good, because it reports only Paseo Harness-specific state and reuses Paseo's archive flow.
* Good, because the check stays read-only and testable without a daemon.
* Bad, because managed-folder detection relies on Paseo's directory shape rather than an explicit
  hook field.

### Persist `projectKey` in workspace metadata instead of warning

* Good, because memory could be addressed by workspace metadata even after the folder is gone.
* Bad, because writing metadata from an archive check violates the hook's read-only contract for
  previews, and restore already recreates the folder at the same path.
* Bad, because it does not address running dsh background jobs.

### Keep the old minimum and skip the hook

* Good, because older Paseo releases keep loading the plugin.
* Bad, because Paseo 0.22 users lose the warnings for state Paseo cannot detect, and the plugin
  would not exercise its new minimum.

### Add plugin-side External MCP or deferred client features

* Good, because the plugin would expose more Paseo features.
* Bad, because External MCP is already a Paseo server feature with no plugin surface, and the
  deferred ACP, `AgentChat`, and `HtmlFrame` additions have no current need here.
