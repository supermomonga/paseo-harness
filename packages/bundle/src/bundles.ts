import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Context } from "@deepseek-ai/cordis";
import { getDshRuntimeVersion } from "@deepseek-ai/dsh-app-boot";
import type { BundleInfo, ChangeResult, IncompatiblePlugin } from "@deepseek-ai/dsh-plugin-manager";
import { parse, stringify } from "yaml";
import type { BundleChange, BundlesState, BundleState, BundleVersions, IncompatibleVersion, Json, PluginRowState } from "../../provider/server/protocol.js";
import { editEntry, entryConfig, entryLayers, FIBER, type Config } from "./config-editor.js";

/**
 * The dsh plugins of the dsh profile this process runs, through dsh's own plugin manager (ADR 66).
 * The host starts a settings process with a Harness profile, or Global's, and puts the pinned pnpm
 * first in its PATH, where the manager looks for it.
 */

const managerOf = (ctx: Context) => {
  const manager = ctx.get("pluginManager");
  if (manager === undefined) throw new Error("dsh's plugin manager is not loaded in this Harness profile.");
  return manager;
};

/** dsh-base and this Bundle: what every profile runs on, which the screen does not list. */
const OWN = new Set(["@deepseek-ai/dsh-base", "@supermomonga/paseo-harness-bundle"]);
const MAX_OUTPUT = 2000;

type LocalizedText = string | Readonly<Record<string, string>>;
const english = (text: LocalizedText | undefined): string | undefined => (typeof text === "string" ? text : (text?.en ?? Object.values(text ?? {})[0]));

const incompatibleVersion = ({ name, version, runtimeVersion, requirements }: IncompatiblePlugin): IncompatibleVersion => ({
  plugin: `${name}@${version}`,
  runtime: runtimeVersion,
  requirements,
});

/** dsh names a package once for each reason it finds; the user approves the package once. */
const incompatibleVersions = (entries: readonly IncompatiblePlugin[] = []): IncompatibleVersion[] => [...new Map(entries.map(incompatibleVersion).map((entry) => [entry.plugin, entry])).values()];

const describeRequirements = ({ plugin, runtime, requirements }: IncompatibleVersion) =>
  `${plugin} supports ${Object.entries(requirements)
    .map(([name, range]) => `${name} ${range}`)
    .join(", ")}, and this is dsh ${runtime}.`;

/** dsh's error codes in words, for the ones a user can meet here. */
const PROBLEMS: Readonly<Record<string, string>> = {
  "invalid-spec": "dsh cannot install from this address.",
  "already-installed": "This plugin is already installed here.",
  "ambiguous-install": "The address did not lead to exactly one package.",
  "not-bundle": "This package is not a dsh plugin.",
  "unexpected-package": "The address holds another package or version than expected.",
  "not-removable": "dsh does not remove this plugin.",
  "bundle-in-use": "The plugin is still running. Try again.",
  "unsupported-platform": "This plugin does not support this operating system.",
};

function problemOf(error: { code: string; diagnostic?: string; incompatible?: IncompatiblePlugin[] }): string {
  if (error.incompatible?.length) return incompatibleVersions(error.incompatible).map(describeRequirements).join(" ");
  return [PROBLEMS[error.code], error.diagnostic].filter((part) => part).join(" ") || error.code;
}

/** The end of pnpm's output, where it names what failed. */
const outputTail = (output: string | undefined) => (output === undefined ? undefined : output.trim().slice(-MAX_OUTPUT));

function changeOf(result: ChangeResult): BundleChange {
  const ok = result.application !== "failed" && result.application !== "cancelled";
  const incompatible = incompatibleVersions(result.error?.incompatible);
  const message = ok
    ? result.warnings?.join("\n")
    : result.error === undefined
      ? (outputTail(result.packageResult?.output) ?? "dsh could not change the plugin.")
      : outputTail(problemOf(result.error));
  return {
    ok,
    ...(result.bundle ? { name: result.bundle } : {}),
    ...(result.version ? { version: result.version } : {}),
    ...(message ? { message } : {}),
    ...(result.pendingBuilds?.length ? { pendingBuilds: result.pendingBuilds } : {}),
    ...(incompatible.length > 0 ? { incompatible } : {}),
    // dsh keeps a plugin it installed but could not start, so that its settings can be corrected.
    ...(!ok && result.stage === "enable" && result.bundle ? { installed: true } : {}),
  };
}

const yamlOf = (config: Config | undefined) => (config === undefined || Object.keys(config).length === 0 ? "" : stringify(config));
const versionOf = (yaml: string) => createHash("sha256").update(yaml).digest("hex").slice(0, 16);

const firstLine = (text: string) => text.trim().split("\n", 1)[0]!.slice(0, 400);

/** Why a plugin's row does not run in this process, or undefined. */
async function rowProblem(ctx: Context, id: string): Promise<string | undefined> {
  const entry = [...(ctx.get("loader")?.entries() ?? [])].find((candidate) => candidate.options.id === id);
  const fiber = entry?.fiber;
  if (entry === undefined || entry.disabled || fiber?.state === FIBER.active) return undefined;
  if (fiber === undefined) return "It could not be loaded.";
  if (fiber.state === FIBER.pending) {
    const missing = Object.keys(fiber.inject).filter((service) => fiber.ctx.get(service as never) === undefined);
    return `It waits for ${missing.join(", ") || "another plugin"}, which this Harness profile does not have.`;
  }
  if (fiber.state !== FIBER.failed) return undefined;
  return await Promise.resolve(fiber.await()).then(
    () => "It did not start.",
    (error: unknown) => `It did not start: ${firstLine(error instanceof Error ? error.message : String(error))}`,
  );
}

async function rowState(ctx: Context, id: string, module: string): Promise<PluginRowState> {
  const layers = entryLayers(ctx, id);
  const yaml = yamlOf(layers?.override);
  const problem = await rowProblem(ctx, id);
  return { id, module, yaml, base: yamlOf(layers?.inherited), version: versionOf(yaml), ...(problem ? { problem } : {}) };
}

/** Whether the profile itself brought a plugin in, rather than dsh's installation offering it. */
const isListed = (bundle: BundleInfo, hidden: ReadonlySet<string>) => !OWN.has(bundle.name) && !hidden.has(bundle.name) && (bundle.enabled || bundle.installed);

export async function listBundles(ctx: Context, hidden: readonly string[]): Promise<BundlesState> {
  const manager = managerOf(ctx);
  const runtime = getDshRuntimeVersion();
  const { exemptions } = manager.listVersionExemptions();
  const skip = new Set(hidden);
  const all = await manager.listBundles();
  const words = (bundle: BundleInfo) => {
    const description = english(bundle.meta?.description as LocalizedText | undefined) ?? bundle.description;
    return { name: bundle.name, title: english(bundle.meta?.title as LocalizedText | undefined) ?? bundle.name, ...(description ? { description } : {}) };
  };
  const state = async (bundle: BundleInfo): Promise<BundleState> => ({
    ...words(bundle),
    ...(bundle.version ? { version: bundle.version } : {}),
    ...(bundle.source ? { source: bundle.source } : {}),
    official: bundle.official,
    enabled: bundle.enabled,
    ...(bundle.update ? { update: bundle.update } : {}),
    ...(bundle.error ? { problem: problemOf(bundle.error) } : {}),
    ...(bundle.error?.incompatible?.length ? { incompatible: incompatibleVersions(bundle.error.incompatible) } : {}),
    approved: bundle.version !== undefined && (exemptions[`${bundle.name}@${bundle.version}`] ?? []).includes(runtime),
    rows: await Promise.all(bundle.rows.map((row) => rowState(ctx, row.rowId, row.moduleName))),
  });
  return {
    runtime,
    bundles: await Promise.all(all.filter((bundle) => isListed(bundle, skip)).map(state)),
    available: all.filter((bundle) => bundle.official && !bundle.enabled && !bundle.installed && !OWN.has(bundle.name) && !skip.has(bundle.name)).map(words),
  };
}

/**
 * The approved install scripts dsh still waits for. dsh writes an approval down before it installs
 * and refuses the same one again, which would stop a change that has a second question.
 */
async function openApprovals(ctx: Context, approved: readonly string[] | undefined): Promise<{ approvedBuilds?: string[] }> {
  if (approved === undefined) return {};
  const settings = parse(await readFile(join(ctx.profileContext.dir, "pnpm-workspace.yaml"), "utf8")) as { allowBuilds?: Record<string, unknown> } | null;
  // Until the user decides, dsh keeps a sentence there instead of true or false.
  return { approvedBuilds: approved.filter((name) => typeof settings?.allowBuilds?.[name] === "string") };
}

/** Adds a plugin by its address, or turns on one that ships with dsh when the address is its name. */
export async function installBundle(ctx: Context, spec: string, options: { approvedBuilds?: string[]; saveExact?: boolean }): Promise<BundleChange> {
  const manager = managerOf(ctx);
  const [shipped] = await manager.listBundles({ names: [spec] });
  if (shipped !== undefined && OWN.has(spec)) return { ok: false, name: spec, message: "Every Harness profile already has this plugin." };
  if (shipped?.availability === "installation") {
    const change = changeOf(await manager.setBundleEnabled(spec, true));
    return { name: spec, ...change, ...(change.ok || change.incompatible ? {} : { installed: true }) };
  }
  return changeOf(await manager.installBundle(spec, { enabled: true, ...options, ...(await openApprovals(ctx, options.approvedBuilds)) }));
}

/** The plugins this process should run but does not, each with its reason. */
export async function inactivePlugins(ctx: Context): Promise<string[]> {
  const bundles = (await managerOf(ctx).listBundles()).filter((bundle) => bundle.enabled && !OWN.has(bundle.name));
  const lines = await Promise.all(
    bundles.map(async (bundle) => {
      const reasons = bundle.error ? [problemOf(bundle.error)] : await Promise.all(bundle.rows.map((row) => rowProblem(ctx, row.rowId)));
      const known = reasons.filter((reason) => reason !== undefined);
      return known.length === 0 ? undefined : `${bundle.name}: ${known.join(" ")}`;
    }),
  );
  return lines.filter((line) => line !== undefined);
}

/** Takes a plugin out, with the configuration it had here: dsh would keep the rows for a plugin that is gone. */
export async function removeBundle(ctx: Context, name: string): Promise<BundleChange> {
  const manager = managerOf(ctx);
  const [bundle] = await manager.listBundles({ names: [name] });
  if (bundle === undefined || (!bundle.enabled && !bundle.installed)) return { ok: true, name };
  for (const row of bundle.rows) {
    const layers = entryLayers(ctx, row.rowId);
    if (layers !== undefined && Object.keys(layers.override).length > 0) await editEntry(ctx, row.rowId, (_current, inherited) => inherited);
  }
  // A plugin that ships with dsh has no package here to remove.
  const result = bundle.installed ? await manager.removeBundle(name) : await manager.setBundleEnabled(name, false);
  return { name, ...changeOf(result) };
}

/**
 * Moves a plugin to a newer version, keeping its configuration. dsh takes only a higher version, so
 * a newer Git commit of the same version replaces the installed one here, which returns if it fails.
 */
export async function updateBundle(ctx: Context, name: string, version: string, options: { spec?: string; approvedBuilds?: string[] }): Promise<BundleChange> {
  const manager = managerOf(ctx);
  const [bundle] = await manager.listBundles({ names: [name] });
  if (bundle === undefined || !bundle.installed) throw new Error(`${name} is not installed here.`);
  const approvals = await openApprovals(ctx, options.approvedBuilds);
  if (options.spec !== undefined && bundle.version === version && bundle.source !== undefined) {
    const removal = await manager.removeBundle(name);
    if (removal.application === "failed") return { name, ...changeOf(removal) };
    const change = changeOf(await manager.installBundle(options.spec, { enabled: bundle.enabled, expected: { name, version }, ...approvals }));
    if (!change.ok) {
      const restore = changeOf(await manager.installBundle(bundle.source, { enabled: bundle.enabled }));
      if (!restore.ok) return { ...change, name, message: `${change.message ?? ""}\nThe earlier commit could not be installed again: ${restore.message ?? ""}`.trim() };
    }
    return { name, ...change };
  }
  const { result, restore } = await manager.updateBundle(name, version, { ...options, ...approvals });
  const change = changeOf(result);
  if (restore !== undefined && !changeOf(restore).ok)
    return { ...change, name, message: `${change.message ?? ""}\nThe earlier version could not be installed again: ${changeOf(restore).message ?? ""}`.trim() };
  return { name, ...change };
}

export async function bundleVersions(ctx: Context, name: string): Promise<BundleVersions> {
  const listed = await managerOf(ctx).listVersions(name);
  if (listed.status === "refused") return { versions: [], problem: listed.reason };
  return {
    installed: listed.installed,
    versions: listed.versions
      .filter((version) => version.bundle)
      .map(({ version, prerelease, tags, incompatible }) => ({
        version,
        prerelease,
        latest: tags.includes("latest"),
        ...(incompatible ? { incompatible: incompatibleVersion(incompatible) } : {}),
      })),
  };
}

export async function approveVersion(ctx: Context, plugin: string, runtime: string, approved: boolean): Promise<BundleChange> {
  return changeOf(await managerOf(ctx).setVersionExemption(plugin, runtime, approved, approved));
}

/** Replaces a row's configuration with the user's YAML; empty text returns it to what the plugin comes with. */
export async function configureRow(ctx: Context, id: string, yaml: string, version: string, hidden: readonly string[]): Promise<BundlesState> {
  const rows = (await managerOf(ctx).listBundles()).filter((bundle) => isListed(bundle, new Set(hidden))).flatMap((bundle) => bundle.rows);
  if (!rows.some((row) => row.rowId === id)) throw new Error(`No plugin here has a "${id}" row.`);
  if (versionOf(yamlOf(entryLayers(ctx, id)?.override)) !== version) throw new Error("These settings changed after the screen loaded them. Reload and try again.");
  let config: unknown;
  try {
    config = parse(yaml);
  } catch (error) {
    throw new Error(`This is not valid YAML: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (config !== null && config !== undefined && (typeof config !== "object" || Array.isArray(config))) throw new Error("Write the settings as `name: value` lines.");
  await editEntry(ctx, id, (_current, inherited) => (config ? (config as Config) : inherited));
  return listBundles(ctx, hidden);
}

/** The configuration in force of the rows a Harness profile's layer builds on. */
export const rowConfigs = (ctx: Context, ids: readonly string[]): Record<string, Record<string, Json>> =>
  Object.fromEntries(ids.map((id) => [id, (entryConfig(ctx, id) ?? {}) as Record<string, Json>]));
