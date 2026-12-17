import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import {
  memoryDeleteRpc,
  memoryGlobalSettingsApplyRpc,
  memoryGlobalSettingsRpc,
  memoryReadRpc,
  memorySaveRpc,
  memorySettingsRpc,
  memoryViewRpc,
  type MemoryView,
  type MemorySettingsStateView,
} from "../shared/memory.js";
import { CHILD_LABELS, PROVIDER_ID } from "./protocol.js";
import { harnessHome } from "./runtime/layout.js";
import {
  deleteMemoryTopic,
  ensureMemoryProject,
  listMemoryTopics,
  memoryProjectForKey,
  readMemoryIndexSnapshot,
  readMemoryProjectState,
  readMemorySettings,
  readMemoryTopic,
  resolveMemoryProject,
  saveMemoryTopic,
  writeMemorySettings,
  type MemoryProject,
} from "./memory-store.js";

/** The project key each running session reported, so the panel can address offline agents too. */
export class MemoryProjectDirectory {
  private readonly keys = new Map<string, string>();

  remember(agentId: string, projectKey: string): void {
    this.keys.set(agentId, projectKey);
  }

  get(agentId: string): string | undefined {
    return this.keys.get(agentId);
  }

  forget(agentId: string): void {
    this.keys.delete(agentId);
  }
}

async function projectForAgent(
  home: string,
  directory: MemoryProjectDirectory,
  agentId: string,
  context: PluginHandlerContext,
): Promise<MemoryProject> {
  let refreshed;
  try {
    refreshed = await context.paseo.agents.ref(agentId).refresh();
  } catch {
    throw new Error("The Paseo agent is not available. Reopen the agent and try again.");
  }
  const snapshot = refreshed?.agent;
  if (snapshot === undefined || snapshot === null) throw new Error("The Paseo agent is not available. Reopen the agent and try again.");
  const provider = (snapshot as { provider?: unknown }).provider;
  if (typeof provider === "string" && provider !== PROVIDER_ID) {
    throw new Error("Auto memory is available for paseo-harness agents only.");
  }
  const labels = snapshot.labels as Readonly<Record<string, string>> | undefined;
  const depth = Number(labels?.[CHILD_LABELS.depth] ?? "0");
  if (Number.isSafeInteger(depth) && depth > 0) {
    throw new Error("Auto memory is not available for paseo-harness child agents in this version.");
  }
  const cwd = snapshot.cwd;
  if (typeof cwd !== "string" || cwd === "") throw new Error("The agent has no working directory to locate its auto memory.");
  const known = directory.get(agentId);
  if (known !== undefined) {
    try {
      return memoryProjectForKey(home, known, cwd);
    } catch {
      // A stale key falls back to resolving from the agent's current cwd.
    }
  }
  const project = await resolveMemoryProject(home, cwd);
  directory.remember(agentId, project.key);
  return project;
}

async function viewOf(project: MemoryProject): Promise<MemoryView> {
  await ensureMemoryProject(project).catch(() => {});
  const [topics, index, settings, state] = await Promise.all([
    listMemoryTopics(project),
    readMemoryIndexSnapshot(project),
    readMemorySettings(project.home),
    readMemoryProjectState(project),
  ]);
  return {
    projectKey: project.key,
    memoryPath: project.projectDir,
    settings: settingsViewOf(settings),
    topics,
    index: {
      text: index.text,
      lines: index.lines,
      bytes: index.bytes,
      rawLines: index.rawLines,
      rawBytes: index.rawBytes,
      truncated: index.truncated,
    },
    state: { lastExtraction: state.lastExtraction ?? null },
  };
}

function settingsViewOf(settings: Awaited<ReturnType<typeof readMemorySettings>>): MemorySettingsStateView {
  return {
    values: settings.values,
    revision: settings.revision,
    ...(settings.warning !== undefined ? { warning: settings.warning } : {}),
  };
}

/** Serves the Memory panel's file and settings RPCs from the shared store. */
export function registerMemoryUi(server: PluginServerContext, directory: MemoryProjectDirectory, environment: NodeJS.ProcessEnv): void {
  const home = harnessHome(environment);
  const project = (agentId: string, context: PluginHandlerContext) => projectForAgent(home, directory, agentId, context);

  server.handle(memoryViewRpc, async ({ agentId }, context) => viewOf(await project(agentId, context)));

  server.handle(memoryReadRpc, async ({ agentId, name }, context) => {
    return { topic: await readMemoryTopic(await project(agentId, context), name) };
  });

  server.handle(memorySaveRpc, async (input, context) => {
    const current = await project(input.agentId, context);
    await saveMemoryTopic(current, {
      name: input.name,
      ...(input.title !== undefined ? { title: input.title } : {}),
      description: input.description,
      type: input.type,
      body: input.body,
      expectedVersion: input.expectedVersion,
    });
    return viewOf(current);
  });

  server.handle(memoryDeleteRpc, async (input, context) => {
    const current = await project(input.agentId, context);
    await deleteMemoryTopic(current, { name: input.name, expectedVersion: input.expectedVersion });
    return viewOf(current);
  });

  server.handle(memorySettingsRpc, async (input, context) => {
    const current = await project(input.agentId, context);
    await writeMemorySettings(
      current.home,
      {
        ...(input.autoMemoryEnabled !== undefined ? { autoMemoryEnabled: input.autoMemoryEnabled } : {}),
        ...(input.autoExtractEnabled !== undefined ? { autoExtractEnabled: input.autoExtractEnabled } : {}),
      },
      input.expectedRevision,
    );
    return viewOf(current);
  });

  server.handle(memoryGlobalSettingsRpc, async () => settingsViewOf(await readMemorySettings(home)));

  server.handle(memoryGlobalSettingsApplyRpc, async (input) => {
    const settings = await writeMemorySettings(
      home,
      {
        ...(input.autoMemoryEnabled !== undefined ? { autoMemoryEnabled: input.autoMemoryEnabled } : {}),
        ...(input.autoExtractEnabled !== undefined ? { autoExtractEnabled: input.autoExtractEnabled } : {}),
      },
      input.expectedRevision,
    );
    return settingsViewOf(settings);
  });
}
