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
