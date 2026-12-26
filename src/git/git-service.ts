import { Repository, type FileStatus, type RepositoryState } from "@napi-rs/simple-git";
import { execFile } from "node:child_process";
import { hasCode } from "../common/has-code.ts";
import { FailedOperation } from "../connection/types.ts";
import type {
  ChangeKind,
  CheckoutParams,
  CommitParams,
  DirectoryParams,
  FileChange,
  ListedChanges,
  PathsParams,
} from "./types.ts";

const CLEAN: RepositoryState = 0;
const TIMEOUT_EXIT_CODE = 124;
// A hook that outlives git keeps git's output open, and `execFile` waits for that.
const OPEN_OUTPUT_LIMIT_MS = 5_000;
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

// `pull.rebase` makes even `--ff-only` refuse uncommitted changes, and `merge.autoStash` can leave conflicts in them.
const PULL = ["pull", "--quiet", "--no-rebase", "--ff-only", "--no-autostash"];
const PUSH = ["-c", "push.autoSetupRemote=true", "push", "--quiet"];
// `apply.whitespace` can change staged lines that end in spaces, or refuse to bring them back.
const STASH = ["-c", "apply.whitespace=nowarn", "stash"];

interface Checkout {
  repository: Repository;
  root: string;
}

interface Head {
  isBranch: boolean;
  branchOrCommit: string;
}

/**
 * Changes git checkouts one action at a time, in the order of the calls. An action that git refuses fails with a
 * `FailedOperation` that has git's own message.
 */
export class GitService {
  private readonly timeoutMs: number;
  private turn: Promise<unknown> = Promise.resolve();

  /** The limit applies to each git command, and an action can run several. */
  constructor(timeoutMs = 120_000) {
    this.timeoutMs = timeoutMs;
  }

  listChanges({ directory }: DirectoryParams): Promise<ListedChanges> {
    return this.inTurn(directory, async ({ repository }) => {
      const files = await repository.statusesAsync({ recurseUntrackedDirs: true });
      return { staged: changesOf(files, stagedChange), unstaged: changesOf(files, unstagedChange) };
    });
  }

  stage({ directory, paths }: PathsParams): Promise<null> {
    return this.inTurn(directory, async ({ root }) => {
      await this.git(root, "--literal-pathspecs", "add", "--", ...paths);
      return null;
    });
  }

  unstage({ directory, paths }: PathsParams): Promise<null> {
    return this.inTurn(directory, async ({ root }) => {
      // `git restore --staged` fails before the first commit.
      await this.git(root, "--literal-pathspecs", "reset", "--quiet", "--", ...paths);
      return null;
    });
  }

  /** Drops the unstaged changes for good, and deletes the files that git doesn't track. */
  reject({ directory, paths }: PathsParams): Promise<null> {
    return this.inTurn(directory, async ({ repository, root }) => {
      const files = await repository.statusesAsync({ recurseUntrackedDirs: true });
      const newPaths = new Set(files.filter((file) => file.isWtNew).map((file) => file.path));
      const tracked = paths.filter((path) => !newPaths.has(path));
      const untracked = paths.filter((path) => newPaths.has(path));
      // The restore goes first because it fails on an unknown path before it changes anything.
      if (tracked.length > 0) {
        await this.git(root, "--literal-pathspecs", "restore", "--worktree", "--", ...tracked);
      }
      if (untracked.length > 0) {
        await this.git(
          root,
          "--literal-pathspecs",
          "clean",
          "--force",
          "--quiet",
          "--",
          ...untracked,
        );
      }
      return null;
    });
  }

  commit({ directory, message }: CommitParams): Promise<null> {
    return this.inTurn(directory, async ({ root }) => {
      await this.git(root, "commit", "--quiet", `--message=${message}`);
      return null;
    });
  }

  /** Fails when both the branch and its remote have new commits. */
  pull({ directory }: DirectoryParams): Promise<null> {
    return this.inTurn(directory, async ({ root }) => {
      await this.git(root, ...PULL);
      return null;
    });
  }

  /** Also publishes a branch that has no upstream. */
  push({ directory }: DirectoryParams): Promise<null> {
    return this.inTurn(directory, async ({ root }) => {
      await this.git(root, ...PUSH);
      return null;
    });
  }

  /** Pulls, unless the branch is unpublished, and then pushes. */
  sync({ directory }: DirectoryParams): Promise<null> {
    return this.inTurn(directory, async ({ repository, root }) => {
      if (!isUnpublished(repository)) {
        await this.git(root, ...PULL);
      }
      await this.git(root, ...PUSH);
      return null;
    });
  }

  /** Switches to a branch and brings the uncommitted changes along. A checkout that fails is undone. */
  checkout({ directory, branch }: CheckoutParams): Promise<null> {
    return this.inTurn(directory, async ({ repository, root }) => {
      // `git stash` would end a merge without an error.
      if (repository.state() !== CLEAN) {
        throw new FailedOperation(
          "other",
          "A merge, a rebase or a similar operation is in progress. Finish or cancel it first.",
        );
      }
      const head = readHead(repository);
      assertNoUntrackedFileInTheWay(
        await repository.statusesAsync({ recurseUntrackedDirs: true, includeIgnored: true }),
      );

      const lastEntry = await this.lastStashEntry(root);
      // `git stash push` can succeed without making an entry, and fail after it has made one.
      const isStashed = async (): Promise<boolean> =>
        (await this.lastStashEntry(root)) !== lastEntry;
      try {
        // Removes the mark `--assume-unchanged` from edited files, which `git stash push` would overwrite unsaved.
        await this.git(root, "update-index", "-q", "--really-refresh");
        await this.git(root, ...STASH, "push", "--quiet", `--message=Changes brought to ${branch}`);
        await this.git(root, "switch", "--quiet", "--no-overwrite-ignore", "--", branch);
        if (await isStashed()) {
          // With `--quiet`, git 2.56 doesn't name the files in conflict.
          await this.git(root, ...STASH, "apply", "--index");
        }
      } catch (error) {
        await this.undoCheckout(root, head, await isStashed(), messageOf(error));
      }
      if (await isStashed()) {
        await this.git(root, ...STASH, "drop", "--quiet");
      }
      return null;
    });
  }

  private async undoCheckout(
    root: string,
    head: Head,
    isStashed: boolean,
    cause: string,
  ): Promise<never> {
    try {
      if (isStashed) {
        // The stash holds nothing of the changes inside submodules.
        await this.git(root, "reset", "--quiet", "--hard", "--no-recurse-submodules");
      }
      // A failing `post-checkout` hook fails a switch that is already made, and would fail this one too.
      const switchBack = ["-c", "core.hooksPath=/dev/null", "switch", "--quiet"];
      await this.git(root, ...switchBack, head.isBranch ? "--" : "--detach", head.branchOrCommit);
      if (isStashed) {
        await this.git(root, ...STASH, "pop", "--index");
      }
    } catch (error) {
      const failures = `The checkout failed: ${cause}\nUndoing it failed too: ${messageOf(error)}`;
      throw new FailedOperation(
        "other",
        isStashed ? `${failures}\nThe uncommitted changes are in git's stash.` : failures,
      );
    }
    throw new FailedOperation("other", `The checkout was undone: ${cause}`);
  }

  private lastStashEntry(root: string): Promise<string> {
    return this.git(root, "for-each-ref", "--format=%(objectname)", "refs/stash");
  }

  private git(root: string, ...args: string[]): Promise<string> {
    const seconds = this.timeoutMs / 1000;
    return new Promise((resolve, reject) => {
      execFile(
        // `execFile`'s own limit stops only git and not its hooks, and SIGTERM makes some hooks lose unstaged changes.
        "timeout",
        ["--signal=INT", String(seconds), "git", ...args],
        {
          cwd: root,
          env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
          maxBuffer: MAX_OUTPUT_BYTES,
          timeout: this.timeoutMs + OPEN_OUTPUT_LIMIT_MS,
        },
        (error, stdout, stderr) => {
          if (error === null) {
            resolve(stdout);
          } else if (error.code === TIMEOUT_EXIT_CODE) {
            reject(new FailedOperation("other", `git didn't finish within ${seconds} seconds`));
          } else {
            // Git prints conflicts and "nothing to commit" on stdout.
            reject(
              new FailedOperation("other", `${stdout}${stderr}`.trim() || error.message.trim()),
            );
          }
        },
      );
    });
  }

  private inTurn<Result>(
    directory: string,
    action: (checkout: Checkout) => Promise<Result>,
  ): Promise<Result> {
    const done = this.turn.then(() => withReason(() => action(openCheckout(directory))));
    this.turn = done.then(
      () => {},
      () => {},
    );
    return done;
  }
}

async function withReason<Result>(operation: () => Promise<Result>): Promise<Result> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof Error && "code" in error) {
      throw new FailedOperation(error.code === "NotFound" ? "notFound" : "other", error.message);
    }
    throw error;
  }
}

function openCheckout(directory: string): Checkout {
  const repository = Repository.discover(directory);
  const root = repository.workdir();
  if (root === null) {
    throw new FailedOperation("wrongType", `${directory} is in a repository without a checkout`);
  }
  return { repository, root };
}

function readHead(repository: Repository): Head {
  const head = repository.head();
  const isBranch = head.isBranch();
  const branchOrCommit = isBranch ? head.shorthand() : head.target();
  if (branchOrCommit === null) {
    throw new FailedOperation(
      "other",
      "HEAD has no commit hash, or a branch name that isn't UTF-8",
    );
  }
  return { isBranch, branchOrCommit };
}

function isUnpublished(repository: Repository): boolean {
  const { isBranch, branchOrCommit } = readHead(repository);
  if (!isBranch) {
    return false;
  }
  try {
    // `Branch.upstream()` is also null once `git fetch --prune` has seen that the branch was deleted on the remote.
    repository.config().getString(`branch.${branchOrCommit}.merge`);
    return false;
  } catch (error) {
    if (hasCode(error, "NotFound")) {
      return true;
    }
    throw error;
  }
}

function changesOf(
  files: FileStatus[],
  changeOf: (file: FileStatus) => ChangeKind | undefined,
): FileChange[] {
  return files.flatMap((file) => {
    const change = changeOf(file);
    return file.path === undefined || change === undefined ? [] : [{ path: file.path, change }];
  });
}

function stagedChange(file: FileStatus): ChangeKind | undefined {
  if (file.isIndexNew) {
    return "added";
  }
  if (file.isIndexDeleted) {
    return "deleted";
  }
  return file.isIndexModified || file.isIndexTypechange ? "modified" : undefined;
}

function unstagedChange(file: FileStatus): ChangeKind | undefined {
  if (file.isConflicted) {
    return "conflicted";
  }
  if (file.isWtNew) {
    return "added";
  }
  if (file.isWtDeleted) {
    return "deleted";
  }
  return file.isWtModified || file.isWtTypechange ? "modified" : undefined;
}

// `git stash push` puts deleted files back, and removes without an error what has taken their place.
function assertNoUntrackedFileInTheWay(files: FileStatus[]): void {
  const deleted = new Set(pathsOf(files, (file) => file.isIndexDeleted || file.isWtDeleted));
  const deletedOrAbove = new Set([...deleted].flatMap(withFoldersAbove));
  const inTheWay = pathsOf(files, (file) => file.isWtNew || file.isIgnored).find(
    (path) =>
      deletedOrAbove.has(path) || withFoldersAbove(path).some((folder) => deleted.has(folder)),
  );
  if (inTheWay !== undefined) {
    throw new FailedOperation(
      "other",
      `Git doesn't track ${inTheWay}, and the checkout could delete it. Move it out of the checkout, or commit the ` +
        "deletion of the tracked file that was there, and try again.",
    );
  }
}

function pathsOf(files: FileStatus[], matches: (file: FileStatus) => boolean): string[] {
  return files.flatMap((file) => {
    // An ignored folder is listed as `folder/`.
    return file.path !== undefined && matches(file) ? [file.path.replace(/\/$/, "")] : [];
  });
}

function withFoldersAbove(path: string): string[] {
  const names = path.split("/");
  return names.map((_name, index) => names.slice(0, index + 1).join("/"));
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
