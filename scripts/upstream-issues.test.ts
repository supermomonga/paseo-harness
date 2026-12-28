import { describe, expect, test } from "bun:test";
import {
  filterUndecidedIssues,
  formatIssueLine,
  issueListArgs,
  listUndecidedIssues,
  parseUpstreamIssues,
  UPSTREAM_ISSUE_AUTHOR,
  type GhRunner,
  type UpstreamIssue,
} from "./upstream-issues/common.ts";

const issue = (
  number: number,
  comments: UpstreamIssue["comments"] = [],
): UpstreamIssue => ({
  number,
  title: `Issue ${number}`,
  url: `https://github.test/issues/${number}`,
  comments,
});

const commentBy = (login: string | undefined) => ({
  author: login === undefined ? null : { login },
});

describe("upstream issue listing", () => {
  test("parses gh issue list JSON with comment authors", () => {
    const parsed = parseUpstreamIssues(
      JSON.stringify([
        {
          number: 78,
          title: "Support Paseo 0.22.4",
          url: "https://github.test/issues/78",
          comments: [
            { author: { login: "supermomonga" } },
            { author: null },
          ],
        },
      ]),
    );
    expect(parsed).toEqual([
      {
        number: 78,
        title: "Support Paseo 0.22.4",
        url: "https://github.test/issues/78",
        comments: [commentBy("supermomonga"), commentBy(undefined)],
      },
    ]);
  });

  test("rejects unexpected gh issue list shapes", () => {
    expect(() => parseUpstreamIssues("{}")).toThrow("did not return an array");
    expect(() => parseUpstreamIssues(JSON.stringify([{ number: 1 }]))).toThrow(
      "Invalid issue fields",
    );
  });

  test("keeps issues without a comment by the authenticated user", () => {
    const issues = [
      issue(1),
      issue(2, [commentBy("someone-else")]),
      issue(3, [commentBy("supermomonga")]),
      issue(4, [commentBy("someone-else"), commentBy("supermomonga")]),
      issue(5, [commentBy(undefined)]),
    ];
    expect(filterUndecidedIssues(issues, "supermomonga").map(({ number }) => number)).toEqual([
      1, 2, 5,
    ]);
  });

  test("lists GitHub Actions issues with the label and no comment by me", async () => {
    const calls: string[][] = [];
    const run: GhRunner = async (args) => {
      calls.push([...args]);
      if (args[0] === "api") return "supermomonga\n";
      return JSON.stringify([
        {
          number: 78,
          title: "Support Paseo 0.22.4",
          url: "https://github.test/issues/78",
          comments: [],
        },
        {
          number: 77,
          title: "Support Paseo 0.22.3",
          url: "https://github.test/issues/77",
          comments: [{ author: { login: "supermomonga" } }],
        },
      ]);
    };

    const issues = await listUndecidedIssues("upstream:paseo", run);
    expect(issues.map(({ number }) => number)).toEqual([78]);
    expect(calls).toEqual([
      ["api", "user", "--jq", ".login"],
      issueListArgs("upstream:paseo"),
    ]);
    expect(issueListArgs("upstream:paseo")).toEqual([
      "issue",
      "list",
      "--author",
      UPSTREAM_ISSUE_AUTHOR,
      "--label",
      "upstream:paseo",
      "--state",
      "open",
      "--limit",
      "100",
      "--json",
      "number,title,url,comments",
    ]);
    expect(UPSTREAM_ISSUE_AUTHOR).toBe("app/github-actions");
  });

  test("formats one line per issue", () => {
    expect(formatIssueLine(issue(78))).toBe(
      "#78\tIssue 78\thttps://github.test/issues/78",
    );
  });
});
