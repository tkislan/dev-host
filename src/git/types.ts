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
  /**
   * What to do with changed, new or ignored files that the branch would overwrite. Without it, they stop the checkout.
   * - `stash`: puts them into the stash and leaves them there. It doesn't keep a `git rm --cached`, and makes no entry
   *   when they have no other change.
   * - `merge`: combines them with the branch's versions, and drops a staged version that differs from the one on disk.
   *   Fails before the switch when one is staged as deleted or renamed.
   * - `discard`: replaces them with the branch's versions. The changes are gone for good.
   *
   * When the call fails, the files can already be in the stash.
   */
  filesInTheWay?: "stash" | "merge" | "discard";
}

export type CheckoutResult =
  | {
      switched: true;
      /** Why `merge` failed after the switch, such as a conflict or a file that git didn't track. The stash keeps a copy. */
      mergeError?: string;
    }
  | {
      switched: false;
      /** Relative to the checkout's root. A folder stands for everything in it. */
      inTheWay: string[];
    };

export interface StashEntry {
  id: string;
  /** As `git stash list` shows it, such as `On main: In the way of topic`. */
  description: string;
}

export interface StashParams extends DirectoryParams {
  id: StashEntry["id"];
}

export type ChangeKind = "added" | "modified" | "deleted";

export interface FileChange {
  /** Relative to the checkout's root. */
  path: string;
  change: ChangeKind;
}

/** A file with staged and unstaged changes is in `staged` and `unstaged`. One in conflict is only in `conflicted`. */
export interface ListedChanges {
  /** The checkout's folder, with a slash at its end. All paths are relative to it. */
  root: string;
  staged: FileChange[];
  unstaged: FileChange[];
  conflicted: string[];
}
