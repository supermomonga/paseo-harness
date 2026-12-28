import { readFile } from "node:fs/promises";
import { load } from "cheerio";
import semver from "semver";
import {
  cliOptions,
  collectRelease,
  fetchHtml,
  newerReleases,
  releaseNotes,
  runMain,
  runReleaseCheck,
  validateVersion,
  type FetchLike,
  type Release,
  type ReleaseProduct,
} from "./releases/common.ts";

export const PASEO_CHANGELOG_URL = "https://paseo.sh/changelog";

export function parsePaseoPage(html: string): Release[] {
  const $ = load(html);
  const releases = new Map<string, Release>();
  $("section.changelog-patch").each((_, element) => {
    const section = $(element);
    const heading = section.find(".changelog-patch-title");
    const notes = section.children(".changelog-release-notes");
    if (heading.length !== 1 || notes.length !== 1) {
      throw new Error("Missing Paseo release heading or notes");
    }
    const version = validateVersion(heading.text().trim());
    collectRelease(releases, {
      version,
      markdown: releaseNotes(notes.html() ?? "", PASEO_CHANGELOG_URL),
      url: `${PASEO_CHANGELOG_URL}#release-${version}`,
    });
  });
  if (!releases.size) throw new Error("No Paseo releases found");
  return [...releases.values()];
}

export async function fetchNewPaseoReleases(currentVersion: string, fetchImpl: FetchLike = fetch): Promise<Release[]> {
  validateVersion(currentVersion);
  // Only stable releases need support work; betas and other prereleases are not tracked.
  return newerReleases(
    parsePaseoPage(await fetchHtml(PASEO_CHANGELOG_URL, fetchImpl)).filter(
      ({ version }) => semver.prerelease(version) === null,
    ),
    currentVersion,
  );
}

export async function currentPaseoVersion(): Promise<string> {
  const pkg = JSON.parse(
    await readFile(new URL("../packages/provider/package.json", import.meta.url), "utf8"),
  ) as { devDependencies?: Record<string, string> };
  return validateVersion(pkg.devDependencies?.["@getpaseo/plugin"]);
}

export const paseo: ReleaseProduct = {
  id: "paseo",
  name: "Paseo",
  labels: ["upstream:paseo"],
  issueTitle: (version) => `Support Paseo ${version}`,
  describe: (release) =>
    `Paseo ${release.version} has been released. Please verify that paseo-harness remains compatible and make any necessary changes.`,
  fetchNewReleases: fetchNewPaseoReleases,
};

runMain(import.meta.url, async () => {
  const options = cliOptions(process.argv.slice(2), process.env);
  await runReleaseCheck({
    ...options,
    product: paseo,
    currentVersion: await currentPaseoVersion(),
  });
});
