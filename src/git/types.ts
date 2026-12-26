export interface IGitStatusOptions {
  /** The host follows the checkout at or above this folder. */
  directory: string;
}
export const IGitStatusOptions = Symbol("IGitStatusOptions");

export interface DirectoryParams {
  /** The action applies to the checkout at or above this folder. */
  directory: string;
}

export interface PathsParams extends DirectoryParams {
  /** Relative to the checkout's root. Without paths, some git commands apply to every file. */
  paths: [string, ...string[]];
}

export interface CommitParams extends DirectoryParams {
  message: string;
}

export interface CheckoutParams extends DirectoryParams {
  /** A local branch, or one that git knows from the remote. */
  branch: string;
  /** What to do with the files in the way. */
  choice?: {
    /** The files that an earlier call listed. */
    paths: string[];
    /**
     * - `stash`: puts them into the stash and leaves them there.
     * - `merge`: combines them with the branch's versions. Fails before the switch when one is staged as deleted or
     *   renamed. When it leaves conflicts, or git doesn't track one of the
     *   files, the call fails after the switch, and the stash keeps a copy.
     * - `discard`: replaces them with the branch's versions. The changes are gone for good.
     */
    action: "stash" | "merge" | "discard";
  };
}

/**
 * The files in the way are relative to the checkout's root. A folder stands for everything in it. When git refuses again
 * after a choice for all of them, the stash has those that git could stash.
 */
export type CheckoutResult = { switched: true } | { switched: false; inTheWay: string[] };

export interface StashEntry {
  id: string;
  /** As `git stash list` shows it, such as `On main: In the way of topic`. */
  description: string;
}

export interface StashParams extends DirectoryParams {
  id: StashEntry["id"];
}

export type ChangeKind = "added" | "modified" | "deleted" | "conflicted";

export interface FileChange {
  /** Relative to the checkout's root. */
  path: string;
  change: ChangeKind;
}

/** A file with both staged and unstaged changes is in both lists. */
export interface ListedChanges {
  staged: FileChange[];
  unstaged: FileChange[];
}
