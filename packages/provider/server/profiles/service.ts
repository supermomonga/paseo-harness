import { readdir } from "node:fs/promises";
import { GLOBAL_SCOPE, isProfileId, PROFILE_OPTION } from "../../shared/profile-rules.js";
import { withAdmin, type AdminProcess } from "../admin.js";
import { errorMessage } from "../errors.js";
import type { HarnessLaunch } from "../harness-process.js";
import type { AdminAction, AdminResults, SessionProfile } from "../protocol.js";
import { harnessHome } from "../runtime/layout.js";
import { resolveRuntime } from "../runtime/resolve.js";
import { resolveTools, toolsEnvironment } from "../runtime/tools.js";
import { dshProfileName, overlayFile, patchFile, profileFolders, removeProfileFolder, skillsDirectory, syncProfileFolder, writeIfChanged } from "./files.js";
import { cachedRows, layerRows, layerText, needsLayer, readRows, type LayerInput, type LayerRows } from "./overlay.js";
import { ProfileStore, profileChoice, type ProfileDefinition, type ProfilesState } from "./store.js";

/** What a session needs to run a Harness profile. */
export interface ProfileLaunch {
  readonly launch: HarnessLaunch;
  /** The profile's environment variables. */
  readonly env: Readonly<Record<string, string>>;
  readonly profile: SessionProfile;
}

/** The Harness profile an agent's provider options name, or undefined when they name none. */
export const requestedProfile = (options: Readonly<Record<string, unknown>> | undefined | null): string | undefined => {
  const value = options?.[PROFILE_OPTION];
  return typeof value === "string" && value !== "" ? value : undefined;
};

/** The profile a session runs: the one it names while it exists, else `default` (ADR 65). */
export function chooseProfile(state: ProfilesState, requested: string | undefined): { profile: ProfileDefinition; deleted?: string } {
  const fallback = state.profiles[0]!;
  if (requested === undefined) return { profile: fallback };
  const profile = isProfileId(requested) ? state.profiles.find((candidate) => candidate.id === requested) : undefined;
  return profile !== undefined ? { profile } : { profile: fallback, deleted: state.removed[requested] ?? requested };
}

/**
 * The Harness profiles of this daemon (ADR 65): starts sessions with them, keeps their dsh profile
 * folders in line with Global, and tells the screens when they change.
 */
export class HarnessProfiles {
  readonly home: string;
  readonly store: ProfileStore;
  /** Running sessions by profile, whose folder a deletion must leave until they end. */
  private readonly held = new Map<string, number>();

  constructor(
    private readonly environment: NodeJS.ProcessEnv = process.env,
    private readonly log: (level: "info" | "warn" | "error", message: string) => void = () => {},
  ) {
    this.home = harnessHome(environment);
    this.store = new ProfileStore(this.home);
  }

  /** Prepares the profile an agent's options name, for one session. */
  async open(options: Readonly<Record<string, unknown>> | undefined | null): Promise<ProfileLaunch> {
    const runtime = await resolveRuntime(this.environment);
    const state = await this.store.read();
    const requested = requestedProfile(options);
    const { profile, deleted } = chooseProfile(state, requested);
    await syncProfileFolder(this.home, profile.id);
    await this.writeLayers(state, [profile], runtime);
    return {
      launch: { ...runtime, profile: dshProfileName(profile.id), patches: [patchFile(this.home, GLOBAL_SCOPE), overlayFile(this.home, profile.id)] },
      env: profile.env,
      profile: {
        id: profile.id,
        name: profile.name,
        chosen: requested !== undefined,
        ...(deleted !== undefined ? { deleted } : {}),
        choices: state.profiles.length > 1 ? state.profiles.map(profileChoice) : [],
      },
    };
  }

  /** Keeps a profile's folder while a session runs in it. */
  hold(id: string): () => void {
    this.held.set(id, (this.held.get(id) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const count = (this.held.get(id) ?? 1) - 1;
      if (count > 0) this.held.set(id, count);
      else {
        this.held.delete(id);
        void this.dropDeleted().catch((error: unknown) => this.log("warn", `Could not delete a Harness profile's folder: ${errorMessage(error)}`));
      }
    };
  }

  /** Deletes the folders of deleted profiles that no session runs in. */
  async dropDeleted(): Promise<void> {
    const known = new Set((await this.store.read()).profiles.map((profile) => profile.id));
    for (const id of await profileFolders(this.home)) if (isProfileId(id) && !known.has(id) && !this.held.has(id)) await removeProfileFolder(this.home, id);
  }

  /** Runs settings actions in a scope's dsh profile, with pnpm for the ones that change plugins. */
  async admin<T>(scope: string, task: (admin: AdminProcess) => Promise<T>, options: { tools?: boolean; signal?: AbortSignal } = {}): Promise<T> {
    const runtime = await resolveRuntime(this.environment);
    const environment = options.tools ? toolsEnvironment(resolveTools(this.environment), runtime, this.environment) : this.environment;
    const signal = options.signal ? { signal: options.signal } : {};
    if (scope === GLOBAL_SCOPE) return withAdmin(environment, task, { launch: runtime, ...signal });
    const env = (await this.store.read()).profiles.find((profile) => profile.id === scope)?.env ?? {};
    await syncProfileFolder(this.home, scope);
    return withAdmin({ ...environment, ...env, PATH: environment.PATH }, task, { launch: { ...runtime, profile: dshProfileName(scope), patches: [patchFile(this.home, GLOBAL_SCOPE)] }, ...signal });
  }

  /** Changes one of Global's settings, and the profiles that build on it. */
  async changeGlobal<K extends AdminAction["kind"]>(action: Extract<AdminAction, { kind: K }>): Promise<AdminResults[K]> {
    const runtime = await resolveRuntime(this.environment);
    const layered = await this.anyLayer(await this.store.read());
    const result = await withAdmin(
      this.environment,
      async (admin) => {
        const value = await admin.run<K>(action);
        // The same process answers what the profiles build on, so that no other has to start for it.
        if (layered) await readRows(this.home, runtime.entry, admin).catch((error: unknown) => this.log("warn", `Could not read Global's settings for the Harness profiles: ${errorMessage(error)}`));
        return value;
      },
      { launch: runtime },
    );
    if (layered) await this.refresh();
    return result;
  }

  /** Brings every profile's folder and layer up to date; running agents reload what changed. */
  async refresh(): Promise<void> {
    const state = await this.store.read();
    for (const profile of state.profiles) await syncProfileFolder(this.home, profile.id);
    await this.writeLayers(state, state.profiles);
  }

  private async layerInput(state: ProfilesState, profile: ProfileDefinition): Promise<LayerInput> {
    const folder = skillsDirectory(this.home, profile.id);
    const linked = (await readdir(folder).catch(() => [])).length > 0;
    return { profile, state, skillsFolder: linked ? folder : undefined };
  }

  private async anyLayer(state: ProfilesState): Promise<boolean> {
    for (const profile of state.profiles) if (needsLayer(await this.layerInput(state, profile))) return true;
    return false;
  }

  private async writeLayers(state: ProfilesState, profiles: readonly ProfileDefinition[], runtime?: HarnessLaunch): Promise<void> {
    let global: LayerRows | undefined;
    for (const profile of profiles) {
      const input = await this.layerInput(state, profile);
      if (needsLayer(input)) global ??= await this.globalRows(runtime ?? (await resolveRuntime(this.environment)));
      await writeIfChanged(overlayFile(this.home, profile.id), layerText(layerRows(input, global ?? {})));
    }
  }

  private async globalRows(runtime: HarnessLaunch): Promise<LayerRows> {
    return (await cachedRows(this.home, runtime.entry)) ?? (await withAdmin(this.environment, (admin) => readRows(this.home, runtime.entry, admin), { launch: runtime }));
  }
}
