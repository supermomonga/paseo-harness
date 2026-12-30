import { execFile } from "node:child_process";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { GLOBAL_SCOPE } from "../../shared/profile-rules.js";
import { PROFILE_NAME } from "../protocol.js";
import { HarnessError } from "../errors.js";
import { isProfileRace, startupTurn } from "../harness-process.js";
import { BUNDLE_DIGEST, BUNDLE_FILES, BUNDLE_NAME, BUNDLE_VERSION } from "../generated/bundle-files.js";
import { BASE_BUNDLE, linkDirectory, readJson, scopeDirectory, WORKSPACE_YAML, writeIfMissing } from "../profiles/files.js";

const MARKER = ".paseo-harness.json";

export type ProfileStatus =
  | { state: "ready"; bundleVersion: string }
  | { state: "missing" | "outdated"; reason: string; bundleVersion?: string };

/** The dsh profile that holds Global: the settings and dsh plugins every Harness profile shares (ADR 65). */
export const profileDirectory = (home: string) => scopeDirectory(home, GLOBAL_SCOPE);
/**
 * The Bundle's one copy, outside the profile's packages because npm does not have it and pnpm would
 * look there, and inside the profiles folder because dsh serves its own packages only to modules there.
 */
const bundleDirectory = (home: string) => join(profileDirectory(home), "bundle");
const bundleLink = (home: string) => join(profileDirectory(home), "node_modules", ...BUNDLE_NAME.split("/"));
/** `bundleDirectory` from the profile's manifest. */
const BUNDLE_SPEC = "link:bundle";

/** Whether Global's dsh profile exists and carries this plugin release's Bundle. */
export async function profileStatus(home: string): Promise<ProfileStatus> {
  const installed = await readJson(join(bundleDirectory(home), "package.json"));
  if (installed === undefined) return { state: "missing", reason: "the Harness Profile has no Bundle" };
  const version = typeof installed.version === "string" ? installed.version : undefined;
  if (version !== BUNDLE_VERSION)
    return {
      state: "outdated",
      reason: `the Harness Profile has Bundle ${version ?? "of an unknown version"}, but this plugin release needs ${BUNDLE_VERSION}`,
      ...(version ? { bundleVersion: version } : {}),
    };
  const marker = await readJson(join(profileDirectory(home), MARKER));
  if (marker?.bundleVersion !== BUNDLE_VERSION) return { state: "outdated", reason: "the Harness Profile setup did not finish" };
  if (marker.bundleDigest !== BUNDLE_DIGEST)
    return { state: "outdated", reason: `the Harness Profile has another build of Bundle ${BUNDLE_VERSION}`, bundleVersion: BUNDLE_VERSION };
  return { state: "ready", bundleVersion: BUNDLE_VERSION };
}

export interface ProvisionOptions {
  readonly home: string;
  /** Runs dsh to check the profile once it is written. */
  readonly node: string;
  readonly entry: string;
  readonly environment?: NodeJS.ProcessEnv;
  readonly report?: (line: string) => void;
}

/**
 * Creates or updates the Harness Profile in the Harness Home (ADR 10, ADR 12). The profile is
 * `@deepseek-ai/dsh-base` plus this release's Bundle, written from the plugin's own copy. Files the
 * user may edit, such as `cordis.patch.yml`, are created only when missing. This profile is Global;
 * each Harness profile's own folder follows it (ADR 65).
 */
export function provisionProfile(options: ProvisionOptions): Promise<void> {
  return oneAtATime(() => writeProfile(options));
}

/**
 * Brings a missing or outdated profile up to this release's Bundle before a session uses it, so a
 * plugin update needs no manual setup (ADR 30). It writes only the profile and runs dsh's check;
 * nothing is downloaded.
 */
export async function ensureProfile(options: ProvisionOptions): Promise<ProfileStatus> {
  const status = await profileStatus(options.home);
  if (status.state === "ready") return status;
  await oneAtATime(async () => {
    if ((await profileStatus(options.home)).state !== "ready") await writeProfile(options);
  });
  return profileStatus(options.home);
}

let queue: Promise<unknown> = Promise.resolve();
/** Setup and a session's refresh may both write the profile; they take turns in this process. */
function oneAtATime<T>(task: () => Promise<T>): Promise<T> {
  const next = queue.then(task, task);
  queue = next.catch(() => {});
  return next;
}

async function writeProfile(options: ProvisionOptions): Promise<void> {
  const { home } = options;
  const report = options.report ?? (() => {});
  const directory = profileDirectory(home);
  await mkdir(directory, { recursive: true });
  await rm(join(directory, MARKER), { force: true });

  const manifestPath = join(directory, "package.json");
  const manifest = (await readJson(manifestPath)) ?? { name: `dsh-profile-${PROFILE_NAME}`, private: true };
  const dependencies = { ...((manifest.dependencies as Record<string, string> | undefined) ?? {}), [BUNDLE_NAME]: BUNDLE_SPEC };
  const dsh = (manifest.dsh as { profile?: { bundles?: string[] } } | undefined) ?? {};
  const bundles = [BASE_BUNDLE, BUNDLE_NAME, ...(dsh.profile?.bundles ?? []).filter((b) => b !== BASE_BUNDLE && b !== BUNDLE_NAME)];
  await writeFile(
    manifestPath,
    `${JSON.stringify({ ...manifest, dependencies, dsh: { ...dsh, profile: { ...dsh.profile, bundles } } }, null, 2)}\n`,
  );
  await writeIfMissing(join(directory, "pnpm-workspace.yaml"), WORKSPACE_YAML);
  await writeIfMissing(
    join(directory, "cordis.patch.yml"),
    "# Your own patch layer for the paseo-harness profile. The plugin never changes this file.\n[]\n",
  );
  await writeIfMissing(join(directory, "cordis.yml"), "[]\n");

  const target = bundleDirectory(home);
  const staging = `${target}.staging-${process.pid}`;
  await rm(staging, { recursive: true, force: true });
  for (const [file, contents] of Object.entries(BUNDLE_FILES)) {
    const path = join(staging, file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, contents);
  }
  await rm(target, { recursive: true, force: true });
  await mkdir(dirname(target), { recursive: true });
  await rename(staging, target);
  // Earlier releases copied the Bundle into the packages themselves.
  await linkDirectory(target, bundleLink(home), true);
  report(`Wrote Bundle ${BUNDLE_VERSION} into ${directory}`);

  const output = await dumpConfig(options);
  if (!output.includes("paseo-harness-startup"))
    throw new HarnessError(
      "PROFILE_CHECK_FAILED",
      `dsh did not load the Bundle in the Harness Profile:\n${output.slice(-2000)}`,
    );
  await writeFile(join(directory, MARKER), `${JSON.stringify({ bundleVersion: BUNDLE_VERSION, bundleDigest: BUNDLE_DIGEST })}\n`);
  report("The Harness Profile is ready");
}

async function dumpConfig(options: ProvisionOptions): Promise<string> {
  const env = { ...(options.environment ?? process.env), DSH_HOME: options.home, DSH_TELEMETRY_MODE: "DISABLED" };
  const run = () =>
    new Promise<string>((resolve) =>
      execFile(
        options.node,
        [options.entry, "--profile", PROFILE_NAME, "--dump-config"],
        { env, timeout: 120_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true },
        (error, stdout, stderr) => resolve(`${stdout}\n${stderr}${error ? `\n${error.message}` : ""}`),
      ),
    );
  // dsh rewrites the profile root as it starts, so the check takes its turn with the plugin's
  // other dsh starts, and runs again if another dsh rewrote the root meanwhile (ADR 28).
  for (let attempt = 1; ; attempt++) {
    const release = await startupTurn();
    const output = await run().finally(release);
    if (attempt >= 3 || !isProfileRace(output)) return output;
  }
}
