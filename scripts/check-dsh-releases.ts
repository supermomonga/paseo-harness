import semver from "semver";
import { MANAGED_DSH_VERSION } from "../packages/provider/server/runtime/pins.ts";
import {
  cliOptions,
  fetchJson,
  runMain,
  runReleaseCheck,
  validateVersion,
  type FetchLike,
  type Release,
  type ReleaseProduct,
} from "./releases/common.ts";

export const DSH_DIST_TAGS_URL = "https://registry.npmjs.org/-/package/@deepseek-ai%2Fdsh/dist-tags";
export const DSH_REPOSITORY_URL = "https://github.com/deepseek-ai/deepseek-harness";
export const DSH_RELEASES_API_URL = "https://api.github.com/repos/deepseek-ai/deepseek-harness/releases";

export function parseDshLatest(distTags: unknown): string {
  if (!distTags || typeof distTags !== "object" || Array.isArray(distTags)) {
    throw new Error("dsh registry dist-tags is not an object");
  }
  return validateVersion((distTags as Record<string, unknown>).latest);
}

export interface DshReleaseEntry {
  version: string;
  markdown: string;
  url: string;
}

export function parseDshReleases(releases: unknown): Map<string, DshReleaseEntry> {
  if (!Array.isArray(releases)) throw new Error("dsh GitHub releases is not an array");
  const found = new Map<string, DshReleaseEntry>();
  for (const raw of releases) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error("Invalid GitHub release");
    }
    const release = raw as Record<string, unknown>;
    if (typeof release.tag_name !== "string" || !release.tag_name.startsWith("dsh-v")) continue;
    const version = validateVersion(release.tag_name.slice("dsh-v".length));
    if (found.has(version)) throw new Error(`Duplicate dsh release: ${version}`);
    const markdown = typeof release.body === "string" ? release.body.trim() : "";
    const htmlUrl =
      typeof release.html_url === "string" && release.html_url !== ""
        ? release.html_url
        : `${DSH_REPOSITORY_URL}/releases/tag/${release.tag_name}`;
    found.set(version, {
      version,
      markdown: markdown || `See the release page for changes in dsh ${version}.`,
      url: htmlUrl,
    });
  }
  return found;
}

export function dshUpdateRelease(
  currentVersion: string,
  latest: string,
  releases: ReadonlyMap<string, DshReleaseEntry>,
): Release {
  validateVersion(currentVersion);
  validateVersion(latest);
  const latestEntry = releases.get(latest);
  if (latestEntry === undefined) {
    throw new Error(`GitHub release dsh-v${latest} was not found`);
  }
  const newer = [...releases.values()]
    .filter(({ version }) => semver.gt(version, currentVersion) && semver.lte(version, latest))
    .sort((a, b) => semver.compare(a.version, b.version));
  const markdown = newer.map((entry) => `### dsh ${entry.version}\n\n${entry.markdown}`).join("\n\n");
  return {
    version: latest,
    markdown,
    url: latestEntry.url,
    urlLabel: "Release",
    sourceUrl: `${DSH_REPOSITORY_URL}/tree/dsh-v${latest}`,
  };
}

export async function fetchNewDshReleases(currentVersion: string, fetchImpl: FetchLike = fetch): Promise<Release[]> {
  validateVersion(currentVersion);
  const latest = parseDshLatest(await fetchJson(DSH_DIST_TAGS_URL, fetchImpl));
  if (semver.compare(latest, currentVersion) <= 0) return [];
  const releases = parseDshReleases(
    await fetchJson(
      `${DSH_RELEASES_API_URL}?per_page=100`,
      fetchImpl,
      {
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        ...(process.env.GH_TOKEN ? { authorization: `Bearer ${process.env.GH_TOKEN}` } : {}),
      },
    ),
  );
  return [dshUpdateRelease(currentVersion, latest, releases)];
}

export async function currentDshVersion(): Promise<string> {
  return validateVersion(MANAGED_DSH_VERSION);
}

export const dsh: ReleaseProduct = {
  id: "dsh",
  name: "dsh",
  labels: ["upstream:dsh"],
  issueTitle: (version) => `Update dsh to ${version}`,
  describe: (release) =>
    `dsh ${release.version} is available. Update the pinned Managed Runtime: set \`MANAGED_DSH_VERSION\` in \`packages/provider/server/runtime/pins.ts\`, run \`bun run lock:dsh\`, and confirm that paseo-harness still works with it.`,
  fetchNewReleases: fetchNewDshReleases,
};

runMain(import.meta.url, async () => {
  const options = cliOptions(process.argv.slice(2), process.env);
  await runReleaseCheck({
    ...options,
    product: dsh,
    currentVersion: await currentDshVersion(),
  });
});
