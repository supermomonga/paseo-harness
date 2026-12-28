import { runGh } from "../releases/common.ts";

export interface UpstreamIssueComment {
  author: { login?: string } | null;
}

export interface UpstreamIssue {
  number: number;
  title: string;
  url: string;
  comments: readonly UpstreamIssueComment[];
}

export type GhRunner = (args: readonly string[]) => Promise<string>;

export const UPSTREAM_ISSUE_AUTHOR = "app/github-actions";

const runGhCommand: GhRunner = (args) => runGh(args);

export function parseUpstreamIssues(json: string): UpstreamIssue[] {
  const parsed: unknown = JSON.parse(json);
  if (!Array.isArray(parsed)) throw new Error("gh issue list did not return an array");
  return parsed.map((value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("Invalid issue from gh issue list");
    }
    const issue = value as Record<string, unknown>;
    if (
      typeof issue.number !== "number" ||
      typeof issue.title !== "string" ||
      typeof issue.url !== "string" ||
      !Array.isArray(issue.comments)
    ) {
      throw new Error("Invalid issue fields from gh issue list");
    }
    const comments = issue.comments.map((comment) => {
      if (!comment || typeof comment !== "object" || Array.isArray(comment)) {
        throw new Error("Invalid issue comment from gh issue list");
      }
      const author = (comment as Record<string, unknown>).author;
      if (author === null || author === undefined) return { author: null };
      if (typeof author !== "object" || Array.isArray(author)) {
        throw new Error("Invalid issue comment author from gh issue list");
      }
      const login = (author as Record<string, unknown>).login;
      if (login !== undefined && typeof login !== "string") {
        throw new Error("Invalid issue comment author login from gh issue list");
      }
      return { author: { login } };
    });
    return {
      number: issue.number,
      title: issue.title,
      url: issue.url,
      comments,
    };
  });
}

export function filterUndecidedIssues(issues: readonly UpstreamIssue[], login: string): UpstreamIssue[] {
  return issues.filter(
    (issue) => !issue.comments.some((comment) => comment.author?.login === login),
  );
}

export function formatIssueLine(issue: UpstreamIssue): string {
  return `#${issue.number}\t${issue.title}\t${issue.url}`;
}

export function issueListArgs(label: string): string[] {
  return [
    "issue",
    "list",
    "--author",
    UPSTREAM_ISSUE_AUTHOR,
    "--label",
    label,
    "--state",
    "open",
    "--limit",
    "100",
    "--json",
    "number,title,url,comments",
  ];
}

export async function currentLogin(run: GhRunner = runGhCommand): Promise<string> {
  const login = (await run(["api", "user", "--jq", ".login"])).trim();
  if (!login) throw new Error("Could not determine the authenticated GitHub login");
  return login;
}

export async function listUndecidedIssues(
  label: string,
  run: GhRunner = runGhCommand,
): Promise<UpstreamIssue[]> {
  const login = await currentLogin(run);
  const issues = parseUpstreamIssues(await run(issueListArgs(label)));
  return filterUndecidedIssues(issues, login);
}

export async function runListCommand(label: string): Promise<void> {
  const issues = await listUndecidedIssues(label);
  if (issues.length === 0) {
    console.error(`No undecided issues for ${label}`);
    return;
  }
  for (const issue of issues) console.log(formatIssueLine(issue));
}
