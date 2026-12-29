import type {
  GitBranchList,
  GitChangeKind,
  GitChanges,
  GitStashEntry,
} from "../protocol/host-response.schema.d.ts";

// Without `--no-optional-locks`, `git status` can lock the index and make another git command fail.
export const STATUS = [
  "--no-optional-locks",
  "status",
  "--porcelain=v2",
  "-z",
  "--no-renames",
  "--untracked-files=all",
];
export const STASH_LIST = ["stash", "list", "--format=%H %gs"];
export const BRANCH_LIST = [
  "for-each-ref",
  "--sort=-committerdate",
  "--format=%(HEAD) %(refname)",
  "refs/heads",
  "refs/remotes",
];

const CHANGE_KINDS = new Map<string, GitChangeKind>([
  ["A", "added"],
  ["M", "modified"],
  ["T", "modified"],
  ["D", "deleted"],
]);
// The `s` flag is for names with a Unicode line separator, which git allows.
const BRANCH_REGEX = /^([* ]) refs\/(?:heads\/(.+)|remotes\/(.+\/.+))$/s;
// Git cuts an error message off after this many bytes, in the middle of a file's name.
const GIT_MESSAGE_BYTES = 4096;

export function parseStatus(output: string): Omit<GitChanges, "root"> {
  const changes: Omit<GitChanges, "root"> = { staged: [], unstaged: [], conflicted: [] };
  for (const entry of output.split("\0").slice(0, -1)) {
    // Git separates the fields with one space, and the path comes last.
    const fields = entry.split(" ");
    const [type, codes = ""] = fields;
    if (type === "?") {
      changes.unstaged.push({ path: fields.slice(1).join(" "), change: "added" });
    } else if (type === "u") {
      changes.conflicted.push(fields.slice(10).join(" "));
    } else if (type === "1") {
      const path = fields.slice(8).join(" ");
      const staged = CHANGE_KINDS.get(codes.charAt(0));
      if (staged !== undefined) {
        changes.staged.push({ path, change: staged });
      }
      const unstaged = CHANGE_KINDS.get(codes.charAt(1));
      if (unstaged !== undefined) {
        changes.unstaged.push({ path, change: unstaged });
      }
    }
  }
  return changes;
}

export function parseStashList(output: string): GitStashEntry[] {
  const lines = output.split("\n").filter((line) => line !== "");
  return lines.map((line) => {
    const space = line.indexOf(" ");
    return { id: line.slice(0, space), description: line.slice(space + 1) };
  });
}

export function parseBranches(output: string, remotes: string[]): GitBranchList {
  const branches: GitBranchList = { local: [], remote: [] };
  const onRemotes = new Set<string>();
  for (const line of output.split("\n")) {
    const [, head, local, tracking] = BRANCH_REGEX.exec(line) ?? [];
    if (local !== undefined) {
      branches.local.push(local);
      if (head === "*") {
        branches.current = local;
      }
    } else if (tracking !== undefined) {
      // The names are sorted, so the last match is the longest: `team/alice` can exist beside `team`.
      const remote = remotes.findLast((name) => tracking.startsWith(`${name}/`));
      const branch = tracking.slice((remote?.length ?? tracking.indexOf("/")) + 1);
      if (branch !== "HEAD") {
        onRemotes.add(branch);
      }
    }
  }
  const locals = new Set(branches.local);
  branches.remote = [...onRemotes].filter((name) => !locals.has(name));
  return branches;
}

/** Reads the files that stopped a `git switch` from its error message, or none when git may have cut that off. */
export function parseFilesInTheWay(message: string): string[] {
  if (Buffer.byteLength(message) >= GIT_MESSAGE_BYTES) {
    return [];
  }
  // Git indents these files with a tab, in every language.
  const lines = message.split("\n").filter((line) => line.startsWith("\t"));
  return lines.map((line) => line.slice(1));
}

/** Removes the user name and password from URLs. */
export function removeCredentials(message: string): string {
  return message.replaceAll(/:\/\/[^\s/]*@/g, "://");
}
