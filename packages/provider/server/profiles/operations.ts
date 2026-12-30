import { randomUUID } from "node:crypto";
import { GLOBAL_SCOPE } from "../../shared/profile-rules.js";
import type { OperationQuestion, PluginList, ProfileOperation, ProfileOperationInput, Updates } from "../../shared/profiles.js";
import type { AdminProcess } from "../admin.js";
import { errorMessage, HarnessError } from "../errors.js";
import type { BundleChange, BundlesState } from "../protocol.js";
import { resolveRuntime } from "../runtime/resolve.js";
import { resolveTools, toolsEnvironment } from "../runtime/tools.js";
import { deselectBundle, holdsBundle, ownBundles } from "./files.js";
import { inspectAddress, parsePinned, readPlugin, remoteCommit, withCheckout, pinnedSpec } from "./repository.js";
import type { HarnessProfiles } from "./service.js";
import type { SkillLibrary, SkillsRun } from "./skills.js";
import { required, type ProfileDefinition } from "./store.js";

/** pnpm downloads and builds; a slow connection needs more than a settings request. */
const PACKAGE_TIMEOUT_MS = 600_000;

/** dsh's optional plugins the screen offers: the ones checked to work without dsh's own web app. */
export const OFFERED_PLUGINS: readonly string[] = ["@deepseek-ai/dsh-experimental-session-search", "@deepseek-ai/dsh-experimental-badge-skill-bundle"];

type Input<K extends ProfileOperationInput["kind"]> = Extract<ProfileOperationInput, { kind: K }>;
type Outcome = Pick<ProfileOperation, "message" | "candidates" | "updates">;
/** A profile that has a plugin of its own. */
type Holder = Pick<ProfileDefinition, "id" | "name">;

/** Stops a change until the user answers. */
class Question extends Error {
  constructor(readonly question: OperationQuestion) {
    super(question.kind);
  }
}

/** Whether dsh itself did not come up, as against refusing an action. */
const didNotStart = (error: unknown) => error instanceof HarnessError && ["HARNESS_EXITED", "HARNESS_START_TIMEOUT", "ADMIN_TIMEOUT"].includes(error.code);

/** The package a plugin's address names, when the address tells. */
const nameInSpec = (spec: string): string | undefined => /^((?:@[^/\s]+\/)?[^@/:\s]+)(?:@[^/\s]*)?$/u.exec(spec)?.[1];

/**
 * The changes to dsh plugins and Skills that download, build, or start dsh (ADR 66). One runs at a
 * time, and the screen reads its state, so closing the screen does not stop it. A change that needs
 * an answer ends with a question; the same change with the answer picks up where it stopped,
 * because what is already done is found done.
 */
export class ProfileOperations {
  private current: ProfileOperation | null = null;
  private abort: AbortController | undefined;
  private running: Promise<void> = Promise.resolve();

  constructor(
    private readonly profiles: HarnessProfiles,
    private readonly skills: SkillLibrary,
    private readonly environment: NodeJS.ProcessEnv = process.env,
    /** Called after a change reached the profiles. */
    private readonly changed: () => void = () => {},
  ) {}

  state(): ProfileOperation | null {
    return this.current;
  }

  /** Refuses a change that would meet the running one in the same folders. */
  requireIdle(): void {
    if (this.current?.state === "running") throw new HarnessError("OPERATION_RUNNING", "Another change to dsh plugins or Skills is still running. Wait for it to finish.");
  }

  start(input: ProfileOperationInput): { id: string } {
    this.requireIdle();
    const id = randomUUID();
    const abort = new AbortController();
    this.abort = abort;
    this.current = { id, input, step: "Starting", state: "running" };
    this.running = this.perform(input, abort.signal).then(
      (outcome) => this.settle(id, { state: "done", ...outcome }),
      (error: unknown) => {
        if (error instanceof Question) this.settle(id, { state: "question", question: error.question });
        else this.settle(id, { state: "failed", message: abort.signal.aborted ? "Cancelled." : errorMessage(error) });
      },
    );
    return { id };
  }

  cancel(id: string): boolean {
    if (this.current?.id !== id || this.current.state !== "running") return false;
    this.abort?.abort();
    return true;
  }

  /** Waits for the change that runs now; for tests and shutdown. */
  settled(): Promise<void> {
    return this.running;
  }

  dispose(): void {
    this.abort?.abort();
  }

  private settle(id: string, changes: Partial<ProfileOperation>): void {
    if (this.current?.id === id) this.current = { ...this.current, ...changes };
  }

  private step(text: string): void {
    if (this.current !== null) this.current = { ...this.current, step: text };
  }

  private async perform(input: ProfileOperationInput, signal: AbortSignal): Promise<Outcome> {
    switch (input.kind) {
      case "inspect":
        this.step(`Reading ${input.address}`);
        return { candidates: await inspectAddress(input.address, this.environment, signal) };
      case "check":
        return { updates: await this.check(input.scope, signal) };
      default:
        break;
    }
    // Even a failed change may have done part of its work.
    try {
      switch (input.kind) {
        case "add":
          return await this.add(input, signal);
        case "remove-plugin":
          return await this.removePlugin(input, signal);
        case "update-plugin":
          return await this.updatePlugin(input, signal);
        case "approve":
          return await this.approve(input, signal);
        case "update-skills":
          this.step("Updating Skills");
          await this.skills.update(input.names, await this.skillsRun(signal));
          return { message: `Updated ${input.names.join(", ")}.` };
        case "remove-skill": {
          this.step(`Removing ${input.name}`);
          const run = await this.skillsRun(signal).catch((error: unknown) => error as Error);
          await this.skills.remove(input.name, () => {
            if (run instanceof Error) throw run;
            return run;
          });
          return { message: `Removed ${input.name}.` };
        }
      }
    } finally {
      await this.profiles.refresh();
      this.changed();
    }
  }

  private async skillsRun(signal: AbortSignal): Promise<SkillsRun> {
    const runtime = await resolveRuntime(this.environment);
    const tools = resolveTools(this.environment);
    return { tools, node: runtime.node, env: toolsEnvironment(tools, runtime, this.environment), signal };
  }

  private admin<T>(scope: string, signal: AbortSignal, task: (admin: AdminProcess) => Promise<T>): Promise<T> {
    return this.profiles.admin(scope, task, { tools: true, signal });
  }

  /** The names of a scope, for messages. */
  private async nameOf(scope: string): Promise<string> {
    return scope === GLOBAL_SCOPE ? "Global" : required(await this.profiles.store.read(), scope).name;
  }

  // --- dsh plugins ----------------------------------------------------------------------------------

  /** The plugins of a scope with their settings. dsh may not start with one of them; then only their names. */
  async plugins(scope: string): Promise<PluginList> {
    await this.nameOf(scope);
    const inherited = await this.inherited(scope);
    try {
      return pluginList(await this.profiles.admin(scope, async (admin) => admin.run({ kind: "bundles.list", hidden: inherited })), inherited);
    } catch (error) {
      const names = didNotStart(error) ? await ownBundles(this.profiles.home, scope) : [];
      if (names.length === 0) throw error;
      return {
        runtime: "",
        plugins: names.map((name) => ({ name, title: name, official: false, enabled: true, approved: false, rows: [] })),
        available: [],
        inherited,
        problem: `dsh does not start with these plugins. Remove the one that causes it.\n${errorMessage(error)}`,
      };
    }
  }

  async configure(scope: string, row: string, yaml: string, version: string): Promise<PluginList> {
    await this.nameOf(scope);
    const inherited = await this.inherited(scope);
    const state = await this.profiles.admin(scope, async (admin) => admin.run({ kind: "bundles.configure", row, yaml, version, hidden: inherited }));
    if (scope === GLOBAL_SCOPE) await this.profiles.refresh();
    return pluginList(state, inherited);
  }

  /** The plugins a scope has from Global. */
  private async inherited(scope: string): Promise<string[]> {
    return scope === GLOBAL_SCOPE ? [] : ownBundles(this.profiles.home, GLOBAL_SCOPE);
  }

  /**
   * Keeps a plugin in Global or in profiles, not in both. Returns the profiles it has to leave for
   * Global, once the user agreed to that.
   */
  private async requireApart(scope: string, name: string, move: boolean): Promise<Holder[]> {
    if (scope !== GLOBAL_SCOPE) {
      if ((await this.inherited(scope)).includes(name)) throw new HarnessError("PLUGIN_GLOBAL", `${name} is in Global, so this profile already has it.`);
      return [];
    }
    const holders: Holder[] = [];
    for (const profile of (await this.profiles.store.read()).profiles) if (await holdsBundle(this.profiles.home, profile.id, name)) holders.push(profile);
    if (holders.length > 0 && !move) throw new Question({ kind: "move", plugin: name, profiles: holders.map((profile) => profile.name) });
    return holders;
  }

  private async add(input: Input<"add">, signal: AbortSignal): Promise<Outcome> {
    await this.nameOf(input.scope);
    const added: string[] = [];
    const notes: string[] = [];
    // The names known beforehand are checked before anything is downloaded, and before Global has them.
    const holders = new Map<string, Holder[]>();
    for (const { spec, name = nameInSpec(spec) } of input.plugins) if (name !== undefined) holders.set(name, await this.requireApart(input.scope, name, input.move === true));
    if (input.plugins.length > 0) {
      const names = await this.admin(input.scope, signal, async (admin) => {
        const result: string[] = [];
        for (const approval of input.approvedVersions ?? []) await succeed(admin.run({ kind: "bundles.approve", plugin: approval.plugin, runtime: approval.runtime, approved: true }));
        for (const plugin of input.plugins) {
          const label = plugin.name ?? plugin.spec;
          this.step(`Installing ${label}`);
          const present = (await admin.run({ kind: "bundles.list", hidden: [] })).bundles.find((bundle) => bundle.name === (plugin.name ?? nameInSpec(plugin.spec)));
          if (present?.enabled) {
            result.push(present.name);
            continue;
          }
          const change = await admin.run({ kind: "bundles.install", spec: plugin.spec, ...(input.approvedBuilds ? { approvedBuilds: input.approvedBuilds } : {}) }, PACKAGE_TIMEOUT_MS);
          if (change.installed) notes.push(`${change.name} was added but does not run yet: ${change.message ?? "dsh gave no reason."}`);
          else requireDone(change, label);
          result.push(change.name ?? label);
        }
        return result;
      });
      // An address tells the package's name only once it is installed.
      for (const name of names) {
        if (!holders.has(name))
          try {
            holders.set(name, await this.requireApart(input.scope, name, input.move === true));
          } catch (error) {
            await this.admin(input.scope, signal, (admin) => admin.run({ kind: "bundles.remove", name }, PACKAGE_TIMEOUT_MS));
            throw error;
          }
        for (const profile of holders.get(name)!) {
          this.step(`Moving ${name} out of ${profile.name}`);
          await this.takeOut(profile.id, name, signal);
        }
      }
      added.push(...names);
    }
    const bySource = new Map<string, string[]>();
    for (const skill of input.skills) {
      this.step(`Adding ${skill.name}`);
      if (skill.local) await this.skills.addLocal(input.scope, skill.name, skill.source);
      else bySource.set(skill.source, [...(bySource.get(skill.source) ?? []), skill.name]);
      added.push(skill.name);
    }
    if (bySource.size > 0) {
      const run = await this.skillsRun(signal);
      for (const [source, names] of bySource) {
        this.step(`Installing ${names.join(", ")}`);
        await this.skills.install(input.scope, source, names, run);
      }
    }
    return { message: [`Added ${added.join(", ")} to ${await this.nameOf(input.scope)}.`, ...notes].join("\n") };
  }

  /** Removes a plugin from one scope, also when dsh does not start with it. */
  private async takeOut(scope: string, name: string, signal: AbortSignal): Promise<void> {
    const remove = () => this.admin(scope, signal, (admin) => admin.run({ kind: "bundles.remove", name }, PACKAGE_TIMEOUT_MS));
    let change: BundleChange;
    try {
      change = await remove();
    } catch (error) {
      if (!didNotStart(error) || signal.aborted) throw error;
      await deselectBundle(this.profiles.home, scope, name);
      change = await remove();
    }
    requireDone(change, name);
  }

  private async removePlugin({ scope, name }: Input<"remove-plugin">, signal: AbortSignal): Promise<Outcome> {
    await this.nameOf(scope);
    this.step(`Removing ${name}`);
    // The profiles stop using one of Global's plugins before its files go.
    if (scope === GLOBAL_SCOPE) for (const profile of (await this.profiles.store.read()).profiles) await deselectBundle(this.profiles.home, profile.id, name);
    await this.takeOut(scope, name, signal);
    return { message: `Removed ${name} from ${await this.nameOf(scope)}.` };
  }

  private async updatePlugin(input: Input<"update-plugin">, signal: AbortSignal): Promise<Outcome> {
    await this.nameOf(input.scope);
    this.step(`Updating ${input.name}`);
    const change = await this.admin(input.scope, signal, async (admin) => {
      for (const approval of input.approvedVersions ?? []) await succeed(admin.run({ kind: "bundles.approve", plugin: approval.plugin, runtime: approval.runtime, approved: true }));
      return admin.run(
        { kind: "bundles.update", name: input.name, version: input.version, ...(input.spec ? { spec: input.spec } : {}), ...(input.approvedBuilds ? { approvedBuilds: input.approvedBuilds } : {}) },
        PACKAGE_TIMEOUT_MS,
      );
    });
    if (!change.installed) requireDone(change, input.name);
    return { message: `Updated ${input.name} to ${input.version}. Agents that run now keep the earlier version until they start again.` };
  }

  private async approve({ scope, plugin, runtime, approved }: Input<"approve">, signal: AbortSignal): Promise<Outcome> {
    await this.nameOf(scope);
    this.step(approved ? `Approving ${plugin}` : `Withdrawing the approval of ${plugin}`);
    await succeed(this.profiles.admin(scope, (admin) => admin.run({ kind: "bundles.approve", plugin, runtime, approved }), { signal }));
    return { message: approved ? `${plugin} now runs on dsh ${runtime}.` : `${plugin} no longer runs on dsh ${runtime}.` };
  }

  // --- updates ----------------------------------------------------------------------------------------

  private async check(scope: string, signal: AbortSignal): Promise<Updates> {
    const updates: Updates = { plugins: [], skills: [], problems: [] };
    this.step("Looking for newer plugins");
    const hidden = await this.inherited(scope);
    const git: BundlesState["bundles"] = [];
    if ((await ownBundles(this.profiles.home, scope)).length > 0)
      await this.admin(scope, signal, async (admin) => {
        const { bundles } = await admin.run({ kind: "bundles.list", hidden });
        for (const bundle of bundles) {
          if (bundle.update === "git") git.push(bundle);
          if (bundle.update !== "registry") continue;
          const listed = await admin.run({ kind: "bundles.versions", name: bundle.name });
          if (listed.problem !== undefined) updates.problems.push(`${bundle.name}: ${listed.problem}`);
          // A stable version comes first; a plugin that runs a prerelease gets the next one too.
          const newest = listed.versions.find((version) => !version.prerelease) ?? (bundle.version?.includes("-") ? listed.versions[0] : undefined);
          if (newest !== undefined)
            updates.plugins.push({ name: bundle.name, installed: bundle.version ?? "", version: newest.version, ...(newest.incompatible ? { incompatible: [newest.incompatible] } : {}) });
        }
      });
    for (const bundle of git)
      try {
        const update = await this.gitUpdate(bundle.name, bundle.source ?? "", bundle.version ?? "", signal);
        if (update !== undefined) updates.plugins.push(update);
      } catch (error) {
        updates.problems.push(`${bundle.name}: ${errorMessage(error)}`);
      }
    this.step("Looking for newer Skills");
    try {
      updates.skills = await this.skills.outdated(await this.skillsRun(signal));
    } catch (error) {
      updates.problems.push(errorMessage(error));
    }
    return updates;
  }

  /** The plugin at the newest commit of its repository, when that is not the installed one. */
  private async gitUpdate(name: string, source: string, installed: string, signal: AbortSignal): Promise<Updates["plugins"][number] | undefined> {
    const pinned = parsePinned(source);
    if (pinned === undefined) return undefined;
    if ((await remoteCommit(pinned.url, this.environment, signal)) === pinned.commit) return undefined;
    return withCheckout(
      pinned.url,
      undefined,
      this.environment,
      async (directory, commit) => {
        const plugin = await readPlugin(pinned.path === "" ? directory : `${directory}/${pinned.path}`);
        if (plugin?.name !== name) throw new HarnessError("PLUGIN_MOVED", "The newest commit no longer has this plugin in the same folder.");
        return { name, installed, version: plugin.version ?? installed, spec: pinnedSpec(pinned.url, commit, pinned.path) };
      },
      signal,
    );
  }
}

const pluginList = ({ runtime, bundles, available }: BundlesState, inherited: string[]): PluginList => ({
  runtime,
  plugins: bundles,
  available: available.filter((plugin) => OFFERED_PLUGINS.includes(plugin.name)),
  inherited,
});

/** Turns a refused change into the question that would let it pass, or into an error. */
function requireDone(change: BundleChange, label: string): void {
  if (change.ok) return;
  const plugin = change.name ?? label;
  if (change.incompatible?.length) throw new Question({ kind: "versions", plugin, versions: change.incompatible });
  if (change.pendingBuilds?.length) throw new Question({ kind: "builds", plugin, packages: change.pendingBuilds });
  throw new HarnessError("PLUGIN_CHANGE_FAILED", `${plugin}: ${change.message ?? "dsh could not change the plugin."}`);
}

async function succeed(change: Promise<BundleChange>): Promise<void> {
  const result = await change;
  if (!result.ok) throw new HarnessError("PLUGIN_CHANGE_FAILED", result.message ?? "dsh could not record the approval.");
}

