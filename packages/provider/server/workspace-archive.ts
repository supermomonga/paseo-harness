import { basename, dirname, resolve } from "node:path";
import type { PluginArchiveWarning, PluginHookWorkspace } from "@getpaseo/plugin/server";
import type { AgentUiState } from "../shared/agent-ui.js";
import { listMemoryTopics, resolveMemoryProject } from "./memory-store.js";
import type { PaseoApi } from "./paseo-api.js";
import { PROVIDER_ID } from "./protocol.js";

/** Stable warning kinds reported to Paseo's archive confirmation. */
export const WORKSPACE_ARCHIVE_WARNING_CODES = {
  backgroundJobs: "paseo-harness.background-jobs",
  orphanedMemory: "paseo-harness.orphaned-memory",
} as const;

/** The Paseo agent fields the archive check needs. */
export interface ArchiveAgentSummary {
  readonly id: string;
  readonly provider: string;
  readonly status: string;
  readonly title: string | null;
  readonly workspaceId?: string;
}

export type ArchiveAgentState = Pick<AgentUiState, "agentId" | "live" | "jobs">;

/** Whether a dsh job is still doing work that archiving would stop. */
function isLiveJob(job: { status: string }): boolean {
  return job.status === "running" || job.status === "stopping";
}

/**
 * Paseo creates a projectless workspace's managed directory as
 * `<paseoHome>/workspaces/<workspaceId>`. The archive hook does not expose Paseo's ownership
 * flag, so check the exact path shape it creates.
 */
export function isPaseoManagedWorkspaceDirectory(workspace: Pick<PluginHookWorkspace, "id" | "cwd">): boolean {
  const directory = resolve(workspace.cwd);
  return basename(directory) === workspace.id && basename(dirname(directory)) === "workspaces";
}

/** A projectless workspace whose folder Paseo owns and removes when it archives the workspace. */
export function isProjectlessManagedWorkspace(
  workspace: Pick<PluginHookWorkspace, "id" | "cwd" | "projectId">,
): boolean {
  return workspace.projectId === null && isPaseoManagedWorkspaceDirectory(workspace);
}

/**
 * Warnings for dsh background jobs that Paseo's own running-agent check does not catch. Agents
 * whose Paseo status is already `running` are left to Paseo's built-in warning.
 */
export function backgroundJobWarnings(
  workspaceId: string,
  agents: readonly ArchiveAgentSummary[],
  states: readonly ArchiveAgentState[],
): PluginArchiveWarning[] {
  const liveJobCounts = new Map<string, number>();
  for (const state of states) {
    if (!state.live) continue;
    const count = state.jobs.filter(isLiveJob).length;
    if (count > 0) liveJobCounts.set(state.agentId, count);
  }
  if (liveJobCounts.size === 0) return [];

  const warnings: PluginArchiveWarning[] = [];
  for (const agent of [...agents].sort((left, right) => left.id.localeCompare(right.id))) {
    if (agent.workspaceId !== workspaceId || agent.provider !== PROVIDER_ID) continue;
    if (agent.status === "running") continue;
    const jobs = liveJobCounts.get(agent.id);
    if (jobs === undefined) continue;
    const name = agent.title?.trim() ? `Agent "${agent.title.trim()}"` : `Agent ${agent.id}`;
    warnings.push({
      code: WORKSPACE_ARCHIVE_WARNING_CODES.backgroundJobs,
      message: `${name} has ${jobs} background ${jobs === 1 ? "job" : "jobs"} still running; archiving will stop ${jobs === 1 ? "it" : "them"}.`,
    });
  }
  return warnings;
}

/**
 * A projectless workspace's auto memory is keyed by its managed folder path. Archiving removes
 * that folder (or removes it when the user forces past Paseo's non-empty-folder warning), leaving
 * the memory in the Harness Home until the workspace is restored and the folder is recreated.
 */
export function orphanedMemoryWarning(
  workspace: Pick<PluginHookWorkspace, "id" | "cwd" | "projectId">,
  memoryTopics: number,
): PluginArchiveWarning | undefined {
  if (!isProjectlessManagedWorkspace(workspace) || memoryTopics <= 0) return undefined;
  return {
    code: WORKSPACE_ARCHIVE_WARNING_CODES.orphanedMemory,
    message: `This workspace has ${memoryTopics} auto ${memoryTopics === 1 ? "memory topic" : "memory topics"} saved for its Paseo-managed folder. Archiving deletes the folder and leaves the memory orphaned in the Harness Home until the workspace is restored.`,
  };
}

export interface WorkspaceArchiveCheckDependencies {
  readonly paseo: PaseoApi;
  readonly states: { all(): readonly ArchiveAgentState[] };
  readonly home: string;
  readonly signal: AbortSignal;
}

async function listWorkspaceAgents(paseo: PaseoApi, workspaceId: string, signal: AbortSignal): Promise<ArchiveAgentSummary[]> {
  const result = await paseo.agents.list({
    filter: { workspaceId, includeArchived: false, includeBackground: true },
    includeBackground: true,
    page: { limit: 100 },
    signal,
  });
  return result.entries.map(({ agent }) => ({
    id: agent.id,
    provider: agent.provider,
    status: agent.status,
    title: agent.title,
    ...(agent.workspaceId !== undefined ? { workspaceId: agent.workspaceId } : {}),
  }));
}

/** Builds the `workspace.archive.before` warnings. Side-effect free, as Paseo also calls it for previews. */
export async function checkWorkspaceArchive(
  workspace: PluginHookWorkspace,
  dependencies: WorkspaceArchiveCheckDependencies,
): Promise<PluginArchiveWarning[]> {
  const liveStates = dependencies.states
    .all()
    .filter((state) => state.live && state.jobs.some(isLiveJob));
  const agents = liveStates.length === 0 ? [] : await listWorkspaceAgents(dependencies.paseo, workspace.id, dependencies.signal);
  const warnings = backgroundJobWarnings(workspace.id, agents, liveStates);
  if (isProjectlessManagedWorkspace(workspace)) {
    const project = await resolveMemoryProject(dependencies.home, workspace.cwd);
    const memoryTopics = (await listMemoryTopics(project)).length;
    const warning = orphanedMemoryWarning(workspace, memoryTopics);
    if (warning !== undefined) warnings.push(warning);
  }
  return warnings;
}
