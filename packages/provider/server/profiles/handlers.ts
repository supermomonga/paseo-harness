import type { PluginServerContext } from "@getpaseo/plugin/server";
import { DEFAULT_PROFILE_ID, isHarness, PROFILE_OPTION } from "../../shared/profile-rules.js";
import {
  pluginConfigureRpc,
  profileAgentsRpc,
  profileCreateRpc,
  profileDetailRpc,
  profileEditRpc,
  profileOperationCancelRpc,
  profileOperationRpc,
  profileOperationStartRpc,
  profilePluginsRpc,
  profileRemoveRpc,
  profilesSubscription,
  projectProfileRpc,
  skillsRpc,
  skillUseRpc,
  type ProfileDetail,
  type ProfileList,
} from "../../shared/profiles.js";
import { errorMessage } from "../errors.js";
import type { PaseoApi } from "../paseo-api.js";
import { copyProfileFolder, moveEnv, scopeDirectory, syncProfileFolder } from "./files.js";
import { ProfileOperations } from "./operations.js";
import { requestedProfile, type HarnessProfiles } from "./service.js";
import { SkillLibrary } from "./skills.js";
import { profileChoice, profileVersion, required, type ProfileDefinition, type ProfilesState } from "./store.js";

type Log = (level: "info" | "warn" | "error", message: string) => void;

const PAGE = 200;
const MAX_PAGES = 50;

/** The profile a project's new agents get: the project's own, else `default` (ADR 65). */
export const projectProfile = (state: Pick<ProfilesState, "projects" | "profiles">, projectId: string | null | undefined): string => {
  const chosen = projectId ? state.projects[projectId] : undefined;
  return state.profiles.some((profile) => profile.id === chosen) ? chosen! : DEFAULT_PROFILE_ID;
};

/** How many agents that are not archived run a profile. */
export async function agentsUsing(api: PaseoApi, profileId: string): Promise<number> {
  let count = 0;
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const listed = await api.agents.list({ filter: { includeArchived: false }, page: { limit: PAGE, ...(cursor ? { cursor } : {}) } });
    for (const { agent } of listed.entries) {
      const { provider, options } = agent as { provider?: string; options?: Record<string, unknown> };
      if (isHarness(provider) && (requestedProfile(options) ?? DEFAULT_PROFILE_ID) === profileId) count++;
    }
    if (!listed.pageInfo.hasMore || !listed.pageInfo.nextCursor) break;
    cursor = listed.pageInfo.nextCursor;
  }
  return count;
}

/** Serves the Harness profiles tab and the composer's choice, and gives new agents their project's profile. */
export function registerProfiles(server: PluginServerContext, profiles: HarnessProfiles, environment: NodeJS.ProcessEnv, log: Log): () => void {
  const { store, home } = profiles;
  const skills = new SkillLibrary(store);
  const operations = new ProfileOperations(profiles, skills, environment);
  const listOf = (state: ProfilesState): ProfileList => ({ profiles: state.profiles.map(profileChoice), projects: { ...state.projects } });
  const detailOf = (profile: ProfileDefinition): ProfileDetail => ({
    id: profile.id,
    name: profile.name,
    description: profile.description,
    prompt: profile.prompt,
    env: { ...profile.env },
    folder: scopeDirectory(home, profile.id),
    version: profileVersion(profile),
  });

  server.addHook("agent.create.before", async ({ request }, { paseo }) => {
    if (!isHarness(request.config.provider) || requestedProfile(request.config.providerOptions) !== undefined) return undefined;
    // An agent opens in `default` when this fails, so its creation goes on.
    try {
      const state = await store.read();
      const projectId = request.workspaceId === null || Object.keys(state.projects).length === 0 ? null : (await paseo.workspaces.ref(request.workspaceId).refresh())?.projectId;
      return { ...request, config: { ...request.config, providerOptions: { ...request.config.providerOptions, [PROFILE_OPTION]: projectProfile(state, projectId) } } };
    } catch (error) {
      log("warn", `Could not find the project's Harness profile: ${errorMessage(error)}`);
      return undefined;
    }
  });

  server.handle(profilesSubscription, async (_input, context) => {
    const release = store.subscribe((state) => void context.push(listOf(state)));
    context.signal.addEventListener("abort", release, { once: true });
    void context.push(listOf(await store.read()));
    return release;
  });
  server.handle(profileDetailRpc, async ({ id }) => detailOf(required(await store.read(), id)));
  server.handle(profileCreateRpc, async ({ name, description, from }) => {
    if (from !== undefined) operations.requireIdle();
    const created = await store.create(name, description, from);
    try {
      if (from !== undefined) {
        await syncProfileFolder(home, from);
        await copyProfileFolder(home, from, created.id);
        const env = moveEnv(created.env, scopeDirectory(home, from), scopeDirectory(home, created.id));
        await store.edit(created.id, { env }, profileVersion(created));
      }
      await profiles.refresh();
    } catch (error) {
      await store.discard(created.id);
      await profiles.dropDeleted();
      throw error;
    }
    return profileChoice(created);
  });
  server.handle(profileEditRpc, async ({ id, version, ...changes }) => {
    const edited = await store.edit(id, changes, version);
    await profiles.refresh();
    return detailOf(edited);
  });
  server.handle(profileAgentsRpc, async ({ id }, { paseo }) => ({ agents: await agentsUsing(paseo, id) }));
  server.handle(profileRemoveRpc, async ({ id }) => {
    operations.requireIdle();
    await store.remove(id);
    await profiles.dropDeleted();
    return { removed: true };
  });
  server.handle(projectProfileRpc, async ({ projectId, profileId }) => {
    await store.setProject(projectId, profileId);
    return { saved: true };
  });
  server.handle(skillsRpc, async () => ({ skills: await skills.list() }));
  server.handle(skillUseRpc, async ({ scope, name, used }) => {
    await skills.use(scope, name, used);
    await profiles.refresh();
    return { skills: await skills.list() };
  });
  server.handle(profilePluginsRpc, ({ scope }) => operations.plugins(scope));
  server.handle(pluginConfigureRpc, ({ scope, row, yaml, version }) => operations.configure(scope, row, yaml, version));
  server.handle(profileOperationStartRpc, (input) => operations.start(input));
  server.handle(profileOperationRpc, () => ({ operation: operations.state() }));
  server.handle(profileOperationCancelRpc, ({ id }) => ({ cancelled: operations.cancel(id) }));

  // Folders whose profile was deleted while a session still ran in them.
  void profiles.dropDeleted().catch((error: unknown) => log("warn", `Could not delete the folders of deleted Harness profiles: ${errorMessage(error)}`));
  return () => operations.dispose();
}
