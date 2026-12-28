import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { load } from "cheerio";
import TurndownService from "turndown";
import semver from "semver";

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

export interface Release {
  version: string;
  markdown: string;
  url: string;
  /** The label before the release URL, such as "Changelog" or "Release". */
  urlLabel?: string;
  sourceUrl?: string;
}

export interface IssueDraft {
  version: string;
  title: string;
  body: string;
  labels: readonly string[];
}

export interface ReleaseProduct {
  id: string;
  name: string;
  labels: readonly string[];
  issueTitle(version: string): string;
  describe(release: Release): string;
  fetchNewReleases(currentVersion: string, fetchImpl?: FetchLike): Promise<Release[]>;
}

export function validateVersion(version: unknown): string {
  if (typeof version !== "string" || semver.valid(version) !== version) {
    throw new Error(`Invalid exact release version: ${String(version)}`);
  }
  return version;
}

export function newerReleases(releases: readonly Release[], currentVersion: string): Release[] {
  validateVersion(currentVersion);
  return releases
    .filter(({ version }) => semver.compare(validateVersion(version), currentVersion) > 0)
    .sort((a, b) => semver.compare(a.version, b.version));
}

export function releaseNotes(html: string, baseUrl: string): string {
  const $ = load(html, {}, false);
  $("script, style").remove();
  $("a, img").each((_, element) => {
    const attribute = element.tagName === "a" ? "href" : "src";
    const target = $(element).attr(attribute);
    if (!target) throw new Error(`Missing changelog ${attribute}`);
    const url = new URL(target, baseUrl);
    if (!["https:", "http:"].includes(url.protocol)) {
      throw new Error(`Unsupported changelog URL: ${url.protocol}`);
    }
    $(element).attr(attribute, url.href);
  });
  const markdown = new TurndownService({
    headingStyle: "atx",
    bulletListMarker: "-",
    codeBlockStyle: "fenced",
  })
    .turndown($.html())
    .trim();
  if (!markdown) throw new Error("Empty changelog notes");
  return markdown;
}

export function collectRelease(releases: Map<string, Release>, release: Release): void {
  validateVersion(release.version);
  if (releases.has(release.version)) {
    throw new Error(`Duplicate release: ${release.version}`);
  }
  releases.set(release.version, release);
}

export async function fetchHtml(url: string | URL, fetchImpl: FetchLike = fetch): Promise<string> {
  const response = await fetchImpl(url, {
    headers: {
      accept: "text/html",
      "user-agent": "paseo-harness-release-check",
    },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`Failed to fetch ${url}: HTTP ${response.status}`);
  return response.text();
}

export async function fetchJson(url: string | URL, fetchImpl: FetchLike = fetch, headers: Record<string, string> = {}): Promise<unknown> {
  const response = await fetchImpl(url, {
    headers: {
      accept: "application/json",
      "user-agent": "paseo-harness-release-check",
      ...headers,
    },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`Failed to fetch ${url}: HTTP ${response.status}`);
  return response.json();
}

export function issueMarker(product: Pick<ReleaseProduct, "id">, version: string): string {
  validateVersion(version);
  return `<!-- paseo-harness:${product.id}-release:${version} -->`;
}

export function buildIssueDraft(product: ReleaseProduct, release: Release): IssueDraft {
  if (!release.markdown.trim()) throw new Error(`Empty changelog for ${release.version}`);
  const title = product.issueTitle(release.version);
  const body = [
    product.describe(release),
    `${release.urlLabel ?? "Changelog"}: ${release.url}`,
    ...(release.sourceUrl ? [`Source: ${release.sourceUrl}`] : []),
    "## Changelog",
    release.markdown.trim(),
    issueMarker(product, release.version),
    "",
  ].join("\n\n");
  return { version: release.version, title, body, labels: [...product.labels] };
}

export function hasMatchingIssue(product: Pick<ReleaseProduct, "id">, draft: IssueDraft, issues: readonly GitHubIssue[]): boolean {
  return issues.some((issue) => issue.title === draft.title || issue.body?.includes(issueMarker(product, draft.version)));
}

export interface CommandOptions {
  input?: string;
  env?: Record<string, string>;
}

export function runCommand(command: string, args: readonly string[], { input, env }: CommandOptions = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...args], {
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.stdin.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) reject(new Error(`${command} ${args[0] ?? ""} failed: ${stderr.trim() || `exit ${String(code)}`}`));
      else resolve(stdout.trim());
    });
    child.stdin.end(input);
  });
}

export function runGh(args: readonly string[], input?: string): Promise<string> {
  return runCommand("gh", args, { input });
}

export interface GitHubIssue {
  title: string;
  body: string | null;
  state: "open" | "closed";
}

export function parseIssuePages(pages: unknown): GitHubIssue[] {
  if (!Array.isArray(pages) || !pages.every(Array.isArray)) {
    throw new Error("Unexpected GitHub issue pages");
  }
  return pages
    .flat()
    .filter((issue: unknown) => {
      if (!issue || typeof issue !== "object") throw new Error("Invalid GitHub issue");
      if ("pull_request" in issue) return false;
      const candidate = issue as Record<string, unknown>;
      if (
        typeof candidate.title !== "string" ||
        (candidate.body !== null && typeof candidate.body !== "string") ||
        !["open", "closed"].includes(String(candidate.state))
      ) {
        throw new Error("Invalid GitHub issue fields");
      }
      return true;
    }) as GitHubIssue[];
}

export const ghIssueClient = {
  async listIssues(repository: string): Promise<GitHubIssue[]> {
    return parseIssuePages(
      JSON.parse(
        await runGh([
          "api",
          "--paginate",
          "--slurp",
          `repos/${repository}/issues?state=all&per_page=100`,
        ]),
      ),
    );
  },
  async createIssue(repository: string, draft: IssueDraft): Promise<string> {
    return runGh(issueCreateArgs(repository, draft), draft.body);
  },
};

export function issueCreateArgs(repository: string, draft: IssueDraft): string[] {
  const args = ["issue", "create", "--repo", repository, "--title", draft.title, "--body-file", "-"];
  for (const label of draft.labels) args.push("--label", label);
  return args;
}

export interface IssueClient {
  listIssues(repository: string): Promise<GitHubIssue[]>;
  createIssue(repository: string, draft: IssueDraft): Promise<string>;
}

export interface RunReleaseCheckOptions {
  product: ReleaseProduct;
  currentVersion: string;
  repository: string | undefined;
  fetchImpl?: FetchLike;
  issueClient?: IssueClient;
  dryRun?: boolean;
  log?: (message: string) => void;
}

export async function runReleaseCheck({
  product,
  currentVersion,
  repository,
  fetchImpl = fetch,
  issueClient = ghIssueClient,
  dryRun = false,
  log = console.log,
}: RunReleaseCheckOptions): Promise<string[]> {
  const releases = await product.fetchNewReleases(currentVersion, fetchImpl);
  const candidates = releases.map((release) => ({
    draft: buildIssueDraft(product, release),
  }));
  // Dry runs preview candidates without requiring GitHub credentials or writing issues.
  const issues = dryRun ? [] : await issueClient.listIssues(repository ?? "");
  const created: string[] = [];
  for (const { draft } of candidates) {
    if (hasMatchingIssue(product, draft, issues)) {
      log(`Skipping ${product.name} ${draft.version}: issue already exists`);
      continue;
    }
    if (dryRun) {
      log(`${draft.title}\n\n${draft.body}`);
      continue;
    }
    const url = await issueClient.createIssue(repository ?? "", draft);
    issues.push({ title: draft.title, body: draft.body, state: "open" });
    created.push(url);
    log(`Created ${product.name} ${draft.version}: ${url}`);
  }
  if (!candidates.length) log(`No ${product.name} release newer than ${currentVersion}`);
  return created;
}

export interface CliOptions {
  dryRun: boolean;
  repository: string | undefined;
}

export function cliOptions(args: readonly string[], env: Record<string, string | undefined>): CliOptions {
  if (args.some((arg) => arg !== "--dry-run")) throw new Error("Usage: [--dry-run]");
  const dryRun = args.includes("--dry-run");
  if (!dryRun && !env.GH_TOKEN) throw new Error("GH_TOKEN is required");
  const repository = env.GITHUB_REPOSITORY;
  if (!dryRun && !/^[^/\s]+\/[^/\s]+$/.test(repository ?? "")) {
    throw new Error("GITHUB_REPOSITORY must be in owner/name format");
  }
  return { dryRun, repository };
}

export function runMain(moduleUrl: string, main: () => Promise<void>): void {
  if (process.argv[1] && moduleUrl === pathToFileURL(process.argv[1]).href) {
    main().catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
  }
}
