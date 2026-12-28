import type { ChangeKind, ListedChanges, StashEntry } from "./types.ts";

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

const CHANGE_KINDS = new Map<string, ChangeKind>([
  ["A", "added"],
  ["M", "modified"],
  ["T", "modified"],
  ["D", "deleted"],
]);
// Git cuts an error message off after this many bytes, in the middle of a file's name.
const GIT_MESSAGE_BYTES = 4096;

export function parseStatus(output: string): Omit<ListedChanges, "root"> {
  const changes: Omit<ListedChanges, "root"> = { staged: [], unstaged: [], conflicted: [] };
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

export function parseStashList(output: string): StashEntry[] {
  const lines = output.split("\n").filter((line) => line !== "");
  return lines.map((line) => {
    const space = line.indexOf(" ");
    return { id: line.slice(0, space), description: line.slice(space + 1) };
  });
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
