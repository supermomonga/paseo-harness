import { describe, expect, test } from "bun:test";
import { MANAGED_DSH_VERSION } from "../packages/provider/server/runtime/pins.ts";
import providerPkg from "../packages/provider/package.json";
import {
  buildIssueDraft,
  cliOptions,
  hasMatchingIssue,
  issueCreateArgs,
  issueMarker,
  newerReleases,
  parseIssuePages,
  releaseNotes,
  runReleaseCheck,
  validateVersion,
  type FetchLike,
  type GitHubIssue,
  type IssueDraft,
} from "./releases/common.ts";
import {
  currentPaseoVersion,
  fetchNewPaseoReleases,
  parsePaseoPage,
  paseo,
} from "./check-paseo-releases.ts";
import {
  currentDshVersion,
  dsh,
  dshUpdateRelease,
  fetchNewDshReleases,
  parseDshLatest,
  parseDshReleases,
} from "./check-dsh-releases.ts";

const pRelease = (version: string, notes = "<p>Release notes</p>") =>
  `<section class="changelog-patch"><div id="release-${version}"><h3 class="changelog-patch-title">${version}</h3></div><div class="changelog-release-notes">${notes}</div></section>`;

function fetchStub(handler: (url: string, init?: RequestInit) => Promise<Response> | Response): {
  calls: string[];
  fetchImpl: FetchLike;
} {
  const calls: string[] = [];
  return {
    calls,
    fetchImpl: async (input, init) => {
      const url = String(input);
      calls.push(url);
      return await handler(url, init);
    },
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function memoryClient(initial: GitHubIssue[] = []) {
  const issues = [...initial];
  const listed: string[] = [];
  const created: { repository: string; draft: IssueDraft }[] = [];
  return {
    issues,
    listed,
    created,
    client: {
      async listIssues(repository: string): Promise<GitHubIssue[]> {
        listed.push(repository);
        return [...issues];
      },
      async createIssue(repository: string, draft: IssueDraft): Promise<string> {
        created.push({ repository, draft });
        issues.push({ title: draft.title, body: draft.body, state: "open" });
        return `https://github.test/issues/${issues.length}`;
      },
    },
  };
}

const release = (version: string) => ({
  version,
  markdown: "Notes",
  url: "https://paseo.sh/changelog",
});

const existingIssue = (product: typeof paseo, version: string, state: "open" | "closed" = "closed"): GitHubIssue => ({
  ...buildIssueDraft(product, release(version)),
  state,
});

describe("release parsing and versions", () => {
  test("reads comparison baselines from the pins and dependency", async () => {
    expect(await currentDshVersion()).toBe(MANAGED_DSH_VERSION);
    expect(await currentPaseoVersion()).toBe(providerPkg.devDependencies["@getpaseo/plugin"]);
  });

  test("orders prereleases numerically and detects newer releases", () => {
    const versions = [
      "0.9.0-beta.1",
      "0.8.0",
      "0.8.0-rc.1",
      "0.8.0-beta.10",
      "0.8.0-beta.2",
      "0.8.0-beta.1",
      "0.7.2",
    ];
    expect(
      newerReleases(
        versions.map(release),
        "0.8.0-beta.1",
      ).map((entry) => entry.version),
    ).toEqual(["0.8.0-beta.2", "0.8.0-beta.10", "0.8.0-rc.1", "0.8.0", "0.9.0-beta.1"]);
    expect(newerReleases([release("0.8.0-beta.2"), release("0.8.0")], "0.8.0")).toEqual([]);
  });

  test.each([["^0.8.0"], ["v0.8.0"], ["0.8"], ["0.8.0-beta.01"], [""], [undefined]])(
    "rejects non-exact version %s",
    (version) => {
      expect(() => validateVersion(version)).toThrow("Invalid exact release version");
    },
  );

  test("extracts Paseo release notes with absolute links", () => {
    const parsed = parsePaseoPage(
      "<article><h2>Paseo 0.8</h2>" +
        pRelease("0.8.0", '<h4>Fixed</h4><p><a href="/docs">Docs</a></p>') +
        pRelease("0.8.0-beta.1") +
        "</article>",
    );
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toEqual({
      version: "0.8.0",
      markdown: "#### Fixed\n\n[Docs](https://paseo.sh/docs)",
      url: "https://paseo.sh/changelog#release-0.8.0",
    });
  });

  test.each([
    ["<h1>Changed layout</h1>"],
    ['<section class="changelog-patch"><h3 class="changelog-patch-title">0.8.0</h3></section>'],
    [pRelease("0.8.0", "")],
    [pRelease("0.8.0") + pRelease("0.8.0")],
    [pRelease("invalid")],
  ])("rejects invalid or incomplete Paseo changelog %#", (html) => {
    expect(() => parsePaseoPage(html)).toThrow();
  });

  test("rejects invalid link protocols instead of dropping the link", () => {
    expect(() => releaseNotes('<a href="javascript:alert(1)">Link</a>', "https://paseo.sh/changelog")).toThrow("Unsupported");
  });

  test("fetches only stable Paseo releases, in version order", async () => {
    const html = ["0.9.0-beta.1", "0.8.1", "0.8.0", "0.8.0-rc.1", "0.8.0-beta.2"].map((version) => pRelease(version)).join("");
    const stub = fetchStub(() => new Response(html));
    expect((await fetchNewPaseoReleases("0.8.0-beta.1", stub.fetchImpl)).map((entry) => entry.version)).toEqual(["0.8.0", "0.8.1"]);
    expect(stub.calls).toEqual(["https://paseo.sh/changelog"]);
  });

  test("creates no Paseo issue when only prereleases are newer", async () => {
    const client = memoryClient();
    const messages: string[] = [];
    const stub = fetchStub(() => new Response(pRelease("0.9.0-beta.1") + pRelease("0.8.0")));
    expect(
      await runReleaseCheck({
        product: paseo,
        currentVersion: "0.8.0",
        repository: "owner/repo",
        fetchImpl: stub.fetchImpl,
        issueClient: client.client,
        log: (message) => messages.push(message),
      }),
    ).toEqual([]);
    expect(client.created).toEqual([]);
    expect(messages).toEqual(["No Paseo release newer than 0.8.0"]);
  });

  test("propagates HTTP and network failures", async () => {
    const httpError = fetchStub(() => new Response("Unavailable", { status: 503 }));
    await expect(fetchNewPaseoReleases("0.8.0", httpError.fetchImpl)).rejects.toThrow("HTTP 503");
    const networkError = fetchStub(() => {
      throw new Error("Network failure");
    });
    await expect(fetchNewPaseoReleases("0.8.0", networkError.fetchImpl)).rejects.toThrow("Network failure");
    await expect(fetchNewDshReleases("0.3.0-rc.2", networkError.fetchImpl)).rejects.toThrow("Network failure");
  });
});

describe("dsh release detection", () => {
  test("reads the latest npm dist-tag and rejects malformed metadata", () => {
    expect(parseDshLatest({ latest: "0.3.0-rc.4", next: "0.3.0-rc.4" })).toBe("0.3.0-rc.4");
    expect(() => parseDshLatest({})).toThrow("Invalid exact release version");
    expect(() => parseDshLatest(null)).toThrow("not an object");
    expect(() => parseDshLatest([])).toThrow("not an object");
  });

  test("reads dsh GitHub releases and combines the notes since the pin", () => {
    const releases = parseDshReleases([
      {
        tag_name: "dsh-v0.3.0-rc.4",
        body: "- Improved Bash compatibility",
        html_url: "https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.4",
      },
      {
        tag_name: "dsh-v0.3.0-rc.3",
        body: "- Enabled CUA by default",
        html_url: "https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.3",
      },
      {
        tag_name: "dsh-v0.3.0-alpha.1",
        body: "- Alpha changes",
        html_url: "https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-alpha.1",
      },
      { tag_name: "other-v1.0.0", body: "Ignored" },
    ]);
    expect(releases.get("0.3.0-rc.4")).toEqual({
      version: "0.3.0-rc.4",
      markdown: "- Improved Bash compatibility",
      url: "https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.4",
    });
    expect(dshUpdateRelease("0.3.0-rc.2", "0.3.0-rc.4", releases)).toEqual({
      version: "0.3.0-rc.4",
      markdown:
        "### dsh 0.3.0-rc.3\n\n- Enabled CUA by default\n\n### dsh 0.3.0-rc.4\n\n- Improved Bash compatibility",
      url: "https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.4",
      urlLabel: "Release",
      sourceUrl: "https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.3.0-rc.4",
    });
    expect(() => parseDshReleases(null)).toThrow("not an array");
    expect(() => parseDshReleases([null])).toThrow("Invalid GitHub release");
    expect(() => parseDshReleases([{ tag_name: "dsh-v0.3.0-rc.4" }, { tag_name: "dsh-v0.3.0-rc.4" }])).toThrow("Duplicate");
    expect(() => dshUpdateRelease("0.3.0-rc.2", "0.3.0-rc.4", new Map())).toThrow("was not found");
  });

  test("returns no release when npm's latest tag is not newer than the pin", async () => {
    const same = fetchStub(() => jsonResponse({ latest: "0.3.0-rc.2" }));
    expect(await fetchNewDshReleases("0.3.0-rc.2", same.fetchImpl)).toEqual([]);
    expect(same.calls).toEqual(["https://registry.npmjs.org/-/package/@deepseek-ai%2Fdsh/dist-tags"]);

    const older = fetchStub(() => jsonResponse({ latest: "0.2.2-rc.5" }));
    expect(await fetchNewDshReleases("0.3.0-rc.2", older.fetchImpl)).toEqual([]);
    expect(older.calls).toHaveLength(1);
  });

  test("fetches the release notes for a newer npm latest tag", async () => {
    const stub = fetchStub((url) => {
      if (url.includes("registry.npmjs.org")) return jsonResponse({ latest: "0.3.0-rc.4", next: "0.3.0-rc.4" });
      return jsonResponse([
        {
          tag_name: "dsh-v0.3.0-rc.4",
          body: "- Improved Bash compatibility",
          html_url: "https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.4",
        },
        {
          tag_name: "dsh-v0.3.0-rc.3",
          body: "- Enabled CUA by default",
          html_url: "https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.3",
        },
      ]);
    });
    expect(await fetchNewDshReleases("0.3.0-rc.2", stub.fetchImpl)).toEqual([
      {
        version: "0.3.0-rc.4",
        markdown:
          "### dsh 0.3.0-rc.3\n\n- Enabled CUA by default\n\n### dsh 0.3.0-rc.4\n\n- Improved Bash compatibility",
        url: "https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.4",
        urlLabel: "Release",
        sourceUrl: "https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.3.0-rc.4",
      },
    ]);
    expect(stub.calls).toEqual([
      "https://registry.npmjs.org/-/package/@deepseek-ai%2Fdsh/dist-tags",
      "https://api.github.com/repos/deepseek-ai/deepseek-harness/releases?per_page=100",
    ]);
  });

  test("fails when the GitHub release cannot be read", async () => {
    const stub = fetchStub((url) => {
      if (url.includes("registry.npmjs.org")) return jsonResponse({ latest: "0.3.0-rc.4" });
      return new Response("Not found", { status: 404 });
    });
    await expect(fetchNewDshReleases("0.3.0-rc.2", stub.fetchImpl)).rejects.toThrow("HTTP 404");
    const missing = fetchStub((url) => {
      if (url.includes("registry.npmjs.org")) return jsonResponse({ latest: "0.3.0-rc.4" });
      return jsonResponse([{ tag_name: "dsh-v0.3.0-rc.3", body: "- CUA" }]);
    });
    await expect(fetchNewDshReleases("0.3.0-rc.2", missing.fetchImpl)).rejects.toThrow("was not found");
  });
});

describe("issue creation", () => {
  test("creates an issue for a newer dsh release with update instructions and notes", async () => {
    const client = memoryClient();
    const stub = fetchStub((url) => {
      if (url.includes("registry.npmjs.org")) return jsonResponse({ latest: "0.3.0-rc.4" });
      return jsonResponse([
        {
          tag_name: "dsh-v0.3.0-rc.4",
          body: "- Improved Bash compatibility",
          html_url: "https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.4",
        },
        {
          tag_name: "dsh-v0.3.0-rc.3",
          body: "- Enabled CUA by default",
          html_url: "https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.3",
        },
      ]);
    });
    const created = await runReleaseCheck({
      product: dsh,
      currentVersion: "0.3.0-rc.2",
      repository: "owner/repo",
      fetchImpl: stub.fetchImpl,
      issueClient: client.client,
      log: () => {},
    });
    expect(created).toEqual(["https://github.test/issues/1"]);
    expect(client.created).toHaveLength(1);
    expect(client.created[0]?.repository).toBe("owner/repo");
    expect(client.created[0]?.draft).toMatchObject({ title: "Update dsh to 0.3.0-rc.4", version: "0.3.0-rc.4" });
    expect(client.created[0]?.draft.labels).toEqual(["upstream:dsh"]);
    expect(client.created[0]?.draft.body).toContain("MANAGED_DSH_VERSION");
    expect(client.created[0]?.draft.body).toContain("Release: https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.4");
    expect(client.created[0]?.draft.body).toContain(
      "## Changelog\n\n### dsh 0.3.0-rc.3\n\n- Enabled CUA by default\n\n### dsh 0.3.0-rc.4\n\n- Improved Bash compatibility",
    );
    expect(client.created[0]?.draft.body).toContain(issueMarker(dsh, "0.3.0-rc.4"));
  });

  test("creates a stable Paseo issue even if a beta issue exists, and never duplicates it", async () => {
    const client = memoryClient([existingIssue(paseo, "0.8.0-beta.1")]);
    const stub = fetchStub(() => new Response(pRelease("0.8.0") + pRelease("0.8.0-beta.1")));
    const options = {
      product: paseo,
      currentVersion: "0.8.0-beta.1",
      repository: "owner/repo",
      fetchImpl: stub.fetchImpl,
      issueClient: client.client,
      log: () => {},
    } as const;
    expect(await runReleaseCheck(options)).toHaveLength(1);
    expect(client.created[0]?.draft).toMatchObject({ title: "Support Paseo 0.8.0", version: "0.8.0" });
    expect(client.created[0]?.draft.labels).toEqual(["upstream:paseo"]);
    expect(client.created[0]?.draft.body).toContain("https://paseo.sh/changelog#release-0.8.0");
    client.issues[0]!.state = "closed";
    expect(await runReleaseCheck(options)).toEqual([]);
    expect(client.created).toHaveLength(1);
  });

  test("resumes after partial failure without duplicating the earlier issue", async () => {
    let failOnce = true;
    const client = memoryClient();
    const flaky = {
      ...client.client,
      async createIssue(repository: string, draft: IssueDraft): Promise<string> {
        if (failOnce) {
          failOnce = false;
          throw new Error("GitHub failure");
        }
        return client.client.createIssue(repository, draft);
      },
    };
    const stub = fetchStub(() => new Response(pRelease("0.8.0") + pRelease("0.8.1")));
    const options = {
      product: paseo,
      currentVersion: "0.8.0-beta.1",
      repository: "owner/repo",
      fetchImpl: stub.fetchImpl,
      issueClient: flaky,
      log: () => {},
    };
    await expect(runReleaseCheck(options)).rejects.toThrow("GitHub failure");
    await runReleaseCheck(options);
    expect(client.issues.map((issue) => issue.title)).toEqual(["Support Paseo 0.8.0", "Support Paseo 0.8.1"]);
  });

  test("matches open and closed exact titles or markers, keeping products and versions separate", () => {
    const draft = buildIssueDraft(paseo, release("0.8.0"));
    expect(hasMatchingIssue(paseo, draft, [{ title: draft.title, body: null, state: "open" }])).toBe(true);
    expect(
      hasMatchingIssue(paseo, draft, [{ title: "Renamed", body: issueMarker(paseo, "0.8.0"), state: "closed" }]),
    ).toBe(true);
    expect(
      hasMatchingIssue(paseo, draft, [existingIssue(dsh, "0.8.0"), existingIssue(paseo, "0.8.0-beta.1")]),
    ).toBe(false);
  });

  test("assigns each product's label to its issue draft and gh issue create", () => {
    const paseoDraft = buildIssueDraft(paseo, release("0.8.0"));
    const dshDraft = buildIssueDraft(dsh, release("0.3.0"));
    expect(paseoDraft.labels).toEqual(["upstream:paseo"]);
    expect(dshDraft.labels).toEqual(["upstream:dsh"]);
    expect(issueCreateArgs("owner/repo", paseoDraft)).toEqual([
      "issue",
      "create",
      "--repo",
      "owner/repo",
      "--title",
      "Support Paseo 0.8.0",
      "--body-file",
      "-",
      "--label",
      "upstream:paseo",
    ]);
    expect(issueCreateArgs("owner/repo", { ...paseoDraft, labels: [] })).toEqual([
      "issue",
      "create",
      "--repo",
      "owner/repo",
      "--title",
      "Support Paseo 0.8.0",
      "--body-file",
      "-",
    ]);
  });

  test("lists issue pages, excludes pull requests and rejects malformed issues", () => {
    const issue = { title: "Issue", body: null, state: "closed" };
    expect(parseIssuePages([[issue], [{ ...issue, pull_request: {} }], [issue]])).toEqual([issue, issue]);
    expect(() => parseIssuePages([issue])).toThrow();
    expect(() => parseIssuePages([[{ title: "invalid" }]])).toThrow();
    expect(parseIssuePages([[{ title: "Issue", body: null, state: "open", pull_request: {} }]])).toEqual([]);
  });

  test("does not create issues when existing issue lookup fails", async () => {
    const client = memoryClient();
    const stub = fetchStub(() => new Response(pRelease("0.8.0")));
    await expect(
      runReleaseCheck({
        product: paseo,
        currentVersion: "0.8.0-beta.1",
        repository: "owner/repo",
        fetchImpl: stub.fetchImpl,
        issueClient: {
          async listIssues() {
            throw new Error("List failed");
          },
          createIssue: client.client.createIssue,
        },
        log: () => {},
      }),
    ).rejects.toThrow("List failed");
    expect(client.created).toEqual([]);
  });

  test("validates all notes before creating any issue", async () => {
    const client = memoryClient();
    const stub = fetchStub(() => new Response(pRelease("0.8.0") + pRelease("0.8.1", "")));
    await expect(
      runReleaseCheck({
        product: paseo,
        currentVersion: "0.8.0-beta.1",
        repository: "owner/repo",
        fetchImpl: stub.fetchImpl,
        issueClient: client.client,
        log: () => {},
      }),
    ).rejects.toThrow("Empty");
    expect(client.created).toEqual([]);
  });

  test("dry-run prints drafts without GitHub access", async () => {
    const client = memoryClient();
    const messages: string[] = [];
    const stub = fetchStub(() => new Response(pRelease("0.8.0")));
    expect(
      await runReleaseCheck({
        product: paseo,
        currentVersion: "0.8.0-beta.1",
        repository: "owner/repo",
        fetchImpl: stub.fetchImpl,
        issueClient: client.client,
        dryRun: true,
        log: (message) => messages.push(message),
      }),
    ).toEqual([]);
    expect(messages[0]).toContain("Support Paseo 0.8.0");
    expect(client.listed).toEqual([]);
    expect(client.created).toEqual([]);
  });

  test("requires credentials for writes and rejects unknown CLI arguments", () => {
    expect(cliOptions(["--dry-run"], {})).toEqual({
      dryRun: true,
      repository: undefined,
    });
    expect(() => cliOptions([], {})).toThrow("GH_TOKEN");
    expect(() => cliOptions([], { GH_TOKEN: "token", GITHUB_REPOSITORY: "invalid" })).toThrow("owner/name");
    expect(() => cliOptions(["--dryrun"], {})).toThrow("Usage");
  });
});
