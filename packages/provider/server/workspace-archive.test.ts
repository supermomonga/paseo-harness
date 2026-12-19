import { afterEach, describe, expect, test } from "bun:test";
import type { PluginHookWorkspace } from "@getpaseo/plugin/server";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveMemoryProject, saveMemoryTopic } from "./memory-store.js";
import type { PaseoApi } from "./paseo-api.js";
import {
  WORKSPACE_ARCHIVE_WARNING_CODES,
  backgroundJobWarnings,
  checkWorkspaceArchive,
  isPaseoManagedWorkspaceDirectory,
  isProjectlessManagedWorkspace,
  orphanedMemoryWarning,
  type ArchiveAgentState,
  type ArchiveAgentSummary,
} from "./workspace-archive.js";

const cleanups: string[] = [];
afterEach(async () => {
  for (const path of cleanups.splice(0)) await rm(path, { recursive: true, force: true });
});

async function tempDirectory(prefix: string): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), prefix));
  cleanups.push(path);
  return path;
}

function managedWorkspace(root: string, overrides: Partial<PluginHookWorkspace> = {}): PluginHookWorkspace {
  const id = "wks_0123456789abcdef";
  return {
    id,
    projectId: null,
    cwd: join(root, "workspaces", id),
    name: "Scratch",
    archivedAt: null,
    untrusted: false,
    metadata: {},
    ...overrides,
  };
}

const agent = (overrides: Partial<ArchiveAgentSummary> & Pick<ArchiveAgentSummary, "id">): ArchiveAgentSummary => ({
  provider: "paseo-harness",
  status: "idle",
  title: null,
  workspaceId: "wks_0123456789abcdef",
  ...overrides,
});

const state = (agentId: string, jobs: Array<"running" | "stopping" | "completed" | "killed" | "failed">, live = true): ArchiveAgentState => ({
  agentId,
  live,
  jobs: jobs.map((status, index) => ({
    id: `${agentId}-${index}`,
    kind: "bash",
    label: `job ${index}`,
    status,
    startedAt: 1,
    outputBytes: 0,
  })),
});

describe("workspace archive path checks", () => {
  test("recognizes only Paseo's exact managed workspace directory shape", () => {
    const workspace = managedWorkspace("/tmp/paseo");
    expect(isPaseoManagedWorkspaceDirectory(workspace)).toBe(true);
    expect(isPaseoManagedWorkspaceDirectory({ ...workspace, cwd: `${workspace.cwd}/nested` })).toBe(false);
    expect(isPaseoManagedWorkspaceDirectory({ ...workspace, cwd: join("/tmp/paseo", workspace.id) })).toBe(false);
    expect(isPaseoManagedWorkspaceDirectory({ ...workspace, cwd: join("/tmp/paseo", "workspaces", "wks_other") })).toBe(false);
    expect(isProjectlessManagedWorkspace(workspace)).toBe(true);
    expect(isProjectlessManagedWorkspace({ ...workspace, projectId: "prj_0123456789abcdef" })).toBe(false);
    expect(isProjectlessManagedWorkspace({ ...workspace, cwd: "/tmp/external" })).toBe(false);
  });
});

describe("background job archive warnings", () => {
  test("warns about live dsh jobs on idle paseo-harness agents, excluding Paseo's own running check", () => {
    const workspaceId = "wks_0123456789abcdef";
    const warnings = backgroundJobWarnings(
      workspaceId,
      [
        agent({ id: "a", title: " Fix tests " }),
        agent({ id: "b", title: "Already running", status: "running" }),
        agent({ id: "c", title: "Other provider", provider: "claude" }),
        agent({ id: "d", title: "Other workspace", workspaceId: "wks_other" }),
        agent({ id: "e" }),
      ],
      [
        state("a", ["running", "completed"]),
        state("b", ["running"]),
        state("c", ["running"]),
        state("d", ["stopping"]),
        state("e", ["running", "stopping"]),
        state("offline", ["running"], false),
      ],
    );
    expect(warnings).toEqual([
      {
        code: WORKSPACE_ARCHIVE_WARNING_CODES.backgroundJobs,
        message: 'Agent "Fix tests" has 1 background job still running; archiving will stop it.',
      },
      {
        code: WORKSPACE_ARCHIVE_WARNING_CODES.backgroundJobs,
        message: "Agent e has 2 background jobs still running; archiving will stop them.",
      },
    ]);
    expect(backgroundJobWarnings(workspaceId, [agent({ id: "a" })], [state("a", ["completed", "killed", "failed"])])).toEqual([]);
  });
});

describe("orphaned memory archive warnings", () => {
  test("warns only for projectless managed folders with saved memory topics", () => {
    const workspace = managedWorkspace("/tmp/paseo");
    expect(orphanedMemoryWarning(workspace, 1)).toEqual({
      code: WORKSPACE_ARCHIVE_WARNING_CODES.orphanedMemory,
      message:
        "This workspace has 1 auto memory topic saved for its Paseo-managed folder. Archiving deletes the folder and leaves the memory orphaned in the Harness Home until the workspace is restored.",
    });
    expect(orphanedMemoryWarning(workspace, 2)?.message).toContain("2 auto memory topics");
    expect(orphanedMemoryWarning(workspace, 0)).toBeUndefined();
    expect(orphanedMemoryWarning({ ...workspace, projectId: "prj_0123456789abcdef" }, 2)).toBeUndefined();
    expect(orphanedMemoryWarning({ ...workspace, cwd: "/tmp/paseo/project" }, 2)).toBeUndefined();
  });
});

describe("workspace archive check", () => {
  test("reads saved memory for a projectless managed folder and forwards the hook signal", async () => {
    const root = await tempDirectory("ph-archive-");
    const home = join(root, "harness-home");
    const workspace = managedWorkspace(root);
    await mkdir(workspace.cwd, { recursive: true });
    const project = await resolveMemoryProject(home, workspace.cwd);
    await saveMemoryTopic(project, {
      name: "feedback-testing",
      description: "Use a real database in tests",
      type: "feedback",
      body: "Use the real database in integration tests.",
      expectedVersion: null,
    });

    const calls: Array<Record<string, unknown>> = [];
    const paseo = {
      agents: {
        list: async (options: Record<string, unknown>) => {
          calls.push(options);
          return {
            entries: [
              {
                agent: {
                  id: "agent-1",
                  provider: "paseo-harness",
                  status: "idle",
                  title: "Fix tests",
                  workspaceId: workspace.id,
                },
              },
            ],
          };
        },
      },
    } as unknown as PaseoApi;
    const states: ArchiveAgentState[] = [state("agent-1", ["running"])];
    const controller = new AbortController();
    const warnings = await checkWorkspaceArchive(workspace, {
      paseo,
      states: { all: () => states },
      home,
      signal: controller.signal,
    });
    expect(calls).toEqual([
      {
        filter: { workspaceId: workspace.id, includeArchived: false, includeBackground: true },
        includeBackground: true,
        page: { limit: 100 },
        signal: controller.signal,
      },
    ]);
    expect(warnings).toEqual([
      {
        code: WORKSPACE_ARCHIVE_WARNING_CODES.backgroundJobs,
        message: 'Agent "Fix tests" has 1 background job still running; archiving will stop it.',
      },
      {
        code: WORKSPACE_ARCHIVE_WARNING_CODES.orphanedMemory,
        message:
          "This workspace has 1 auto memory topic saved for its Paseo-managed folder. Archiving deletes the folder and leaves the memory orphaned in the Harness Home until the workspace is restored.",
      },
    ]);
  });

  test("skips the agent lookup when no session reports live jobs and returns no warnings for an ordinary workspace", async () => {
    const root = await tempDirectory("ph-archive-");
    const paseo = {
      agents: {
        list: async () => {
          throw new Error("should not list agents without live jobs");
        },
      },
    } as unknown as PaseoApi;
    const workspace = managedWorkspace(root, { projectId: "prj_0123456789abcdef" });
    const warnings = await checkWorkspaceArchive(workspace, {
      paseo,
      states: { all: () => [state("agent-1", ["completed"])] },
      home: join(root, "harness-home"),
      signal: new AbortController().signal,
    });
    expect(warnings).toEqual([]);
  });

  test("lets lookup failures reject so Paseo reports them as an overridable check_failed warning", async () => {
    const root = await tempDirectory("ph-archive-");
    const paseo = {
      agents: {
        list: async () => {
          throw new Error("workspace agent lookup failed");
        },
      },
    } as unknown as PaseoApi;
    await expect(
      checkWorkspaceArchive(managedWorkspace(root), {
        paseo,
        states: { all: () => [state("agent-1", ["running"])] },
        home: join(root, "harness-home"),
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow("workspace agent lookup failed");
  });
});
