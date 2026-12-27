import { Repository, type FileStatus } from "@napi-rs/simple-git";
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { hasCode } from "../common/has-code.ts";
import { FailedOperation } from "../connection/types.ts";
import type {
  ChangeKind,
  CheckoutParams,
  CheckoutResult,
  CommitParams,
  DirectoryParams,
  FileChange,
  ListedChanges,
  PathsParams,
  StashEntry,
  StashParams,
} from "./types.ts";

const TIMEOUT_EXIT_CODE = 124;
// A hook that outlives git keeps git's output open, and `execFile` waits for that.
const OPEN_OUTPUT_LIMIT_MS = 5_000;
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
// Git cuts an error message off after this many bytes, in the middle of a file's name.
const GIT_MESSAGE_BYTES = 4096;

// `pull.rebase` makes even `--ff-only` refuse uncommitted changes, `merge.autoStash` can leave conflicts in them, and
// `--squash` in `branch.<name>.mergeOptions` stages the new commits' changes without moving the branch.
const PULL = ["pull", "--quiet", "--no-rebase", "--ff-only", "--no-autostash", "--no-squash"];
const PUSH = ["-c", "push.autoSetupRemote=true", "push", "--quiet"];
// Without these flags, git replaces ignored files and can drop changes inside submodules, both without an error.
const SWITCH = ["switch", "--quiet", "--no-overwrite-ignore", "--no-recurse-submodules"];
// `apply.whitespace` can make `git stash push` fail after it has made its entry.
const STASH = ["-c", "apply.whitespace=nowarn", "stash"];

interface OpenRepository {
  repository: Repository;
  root: string;
  sharedDirectory: string;
}

/**
 * Changes git checkouts. In one repository, with all its worktrees, one action runs at a time, in the order of the
 * calls. A failed action rejects with a `FailedOperation`. When git refused it, the message is git's own, without the
 * user name and password in URLs.
 */
export class GitService {
  private readonly timeoutMs: number;
  private readonly turns = new Map<string, Promise<unknown>>();

  /** The limit applies to each git command, and an action can run several. */
  constructor(timeoutMs = 120_000) {
    this.timeoutMs = timeoutMs;
  }

  /** Doesn't wait for a running action, and can fail or show a state in the middle of one. */
  listChanges({ directory }: DirectoryParams): Promise<ListedChanges> {
    return withReason(async () => {
      const { repository, root } = openRepository(directory);
      const files = await repository.statusesAsync({ recurseUntrackedDirs: true });
      return {
        root,
        staged: changesOf(files, stagedChange),
        unstaged: changesOf(files, unstagedChange),
        conflicted: files.flatMap((file) =>
          file.isConflicted && file.path !== undefined ? [file.path] : [],
        ),
      };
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
        // With `submodule.recurse`, git would also drop what is staged inside a submodule.
        const restore = ["restore", "--worktree", "--no-recurse-submodules"];
        await this.git(root, "--literal-pathspecs", ...restore, "--", ...tracked);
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

  /**
   * Switches to a branch as a plain `git switch` does, which leaves the uncommitted changes in place. When git refuses
   * because the branch would overwrite some of them, and `filesInTheWay` isn't given, nothing changes, and the result
   * lists those files. The call fails instead when their names take more than about 4 KB.
   */
  checkout({ directory, branch, filesInTheWay }: CheckoutParams): Promise<CheckoutResult> {
    return this.inTurn(directory, async ({ repository, root }) => {
      const result = await this.switchBranch(root, branch);
      if (result.switched || filesInTheWay === undefined) {
        return result;
      }

      const files = await repository.statusesAsync();
      const deleted = new Set(files.filter((file) => file.isIndexDeleted).map((file) => file.path));
      const stagedDeletions = result.inTheWay.filter((path) => deleted.has(path));
      if (filesInTheWay === "merge" && stagedDeletions.length > 0) {
        // After a staged rename, git would drop the branch's changes to the file without an error.
        throw new FailedOperation(
          "other",
          `Can't merge a staged deletion or rename: ${stagedDeletions.join(", ")}`,
        );
      }

      const [entryBefore] = await this.readStash(root);
      // With paths, `git stash push` fails on a staged deletion.
      if (stagedDeletions.length > 0) {
        await this.git(root, "--literal-pathspecs", "reset", "--quiet", "--", ...stagedDeletions);
      }
      const push = ["push", "--quiet", "--all", `--message=In the way of ${branch}`];
      await this.git(root, "--literal-pathspecs", ...STASH, ...push, "--", ...result.inTheWay);
      await this.git(root, ...SWITCH, "--", branch);
      const [entryAfter] = await this.readStash(root);
      // `git stash push` can succeed without making an entry, and the newest one is then the user's.
      if (filesInTheWay === "stash" || entryAfter?.id === entryBefore?.id) {
        return { switched: true };
      }
      if (filesInTheWay === "discard") {
        await this.git(root, "stash", "drop");
        return { switched: true };
      }
      try {
        await this.git(root, ...STASH, "pop");
        return { switched: true };
      } catch (error) {
        if (error instanceof FailedOperation) {
          return { switched: true, mergeError: error.message };
        }
        throw error;
      }
    });
  }

  /** The newest entry comes first. */
  listStash({ directory }: DirectoryParams): Promise<StashEntry[]> {
    return this.inTurn(directory, ({ root }) => this.readStash(root));
  }

  dropStash({ directory, id }: StashParams): Promise<null> {
    return this.inTurn(directory, async ({ root }) => {
      await this.git(root, "stash", "drop", await this.findEntry(root, id));
      return null;
    });
  }

  /**
   * Merges the entry into the files and removes it. Conflicts are a failure too: the files have changed then. The entry
   * stays after each failure.
   */
  restoreStash({ directory, id }: StashParams): Promise<null> {
    return this.inTurn(directory, async ({ root }) => {
      await this.git(root, ...STASH, "pop", await this.findEntry(root, id));
      return null;
    });
  }

  private async switchBranch(root: string, branch: string): Promise<CheckoutResult> {
    try {
      await this.git(root, ...SWITCH, "--", branch);
      return { switched: true };
    } catch (error) {
      const message = error instanceof FailedOperation ? error.message : "";
      const lines = message.split("\n");
      // Git indents the files in the way with a tab, in every language.
      const inTheWay = lines.filter((line) => line.startsWith("\t")).map((line) => line.slice(1));
      if (inTheWay.length === 0 || Buffer.byteLength(message) >= GIT_MESSAGE_BYTES) {
        throw error;
      }
      return { switched: false, inTheWay };
    }
  }

  private async findEntry(root: string, id: string): Promise<string> {
    const index = (await this.readStash(root)).findIndex((entry) => entry.id === id);
    if (index === -1) {
      throw new FailedOperation("notFound", "The stash no longer has this entry");
    }
    return `stash@{${index}}`;
  }

  private async readStash(root: string): Promise<StashEntry[]> {
    const output = await this.git(root, "stash", "list", "--format=%H %gs");
    const lines = output.split("\n").filter((line) => line !== "");
    return lines.map((line) => {
      const space = line.indexOf(" ");
      return { id: line.slice(0, space), description: line.slice(space + 1) };
    });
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
          env: {
            ...process.env,
            // The library ignores these, and git would follow them to another repository.
            GIT_DIR: undefined,
            GIT_WORK_TREE: undefined,
            GIT_INDEX_FILE: undefined,
            GIT_TERMINAL_PROMPT: "0",
          },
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
            const output = `${stderr}${stdout}`.trim() || error.message.trim();
            // Git names the user whose password it lacks, which is the token in `https://<token>@github.com/`.
            reject(new FailedOperation("other", output.replaceAll(/:\/\/[^\s/]*@/g, "://")));
          }
        },
      );
    });
  }

  private inTurn<Result>(
    directory: string,
    action: (open: OpenRepository) => Promise<Result>,
  ): Promise<Result> {
    return withReason(() => {
      const open = openRepository(directory);
      const before = this.turns.get(open.sharedDirectory) ?? Promise.resolve();
      const done = before.then(() => action(open));
      this.turns.set(
        open.sharedDirectory,
        done.catch(() => {}),
      );
      return done;
    });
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

function openRepository(directory: string): OpenRepository {
  const repository = Repository.discover(directory);
  const root = repository.workdir();
  if (root === null) {
    throw new FailedOperation("wrongType", `${directory} is in a repository without a checkout`);
  }
  // Git keeps a linked worktree's own directory at `worktrees/<id>` in the shared one.
  const sharedDirectory = resolve(repository.path(), repository.isWorktree() ? "../.." : ".");
  return { repository, root, sharedDirectory };
}

function isUnpublished(repository: Repository): boolean {
  const head = repository.head();
  const branch = head.isBranch() ? head.shorthand() : null;
  if (branch === null) {
    return false;
  }
  try {
    // `Branch.upstream()` is also null once `git fetch --prune` has seen that the branch was deleted on the remote.
    repository.config().getString(`branch.${branch}.merge`);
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
  if (file.isWtNew) {
    return "added";
  }
  if (file.isWtDeleted) {
    return "deleted";
  }
  return file.isWtModified || file.isWtTypechange ? "modified" : undefined;
}
