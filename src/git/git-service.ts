import { Repository } from "@napi-rs/simple-git";
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { hasCode } from "../common/has-code.ts";
import type { IHostService } from "../common/types.ts";
import { FailedOperation, type IGitHandler } from "../connection/types.ts";
import type {
  GitBranchList,
  GitChangeKind,
  GitChanges,
  GitCheckoutResult,
  GitFileChange,
  GitStashEntry,
  GitStashList,
} from "../protocol/host-response.schema.d.ts";
import type {
  GitCheckoutParams,
  GitCommitParams,
  GitDirectoryParams,
  GitPathsParams,
  GitStashParams,
} from "../protocol/server-message.schema.d.ts";
import {
  BRANCH_LIST,
  parseBranches,
  parseFilesInTheWay,
  parseStashList,
  parseStatus,
  removeCredentials,
  STASH_LIST,
  STATUS,
} from "./git-output.ts";

const TIMEOUT_EXIT_CODE = 124;
// A hook that outlives git keeps git's output open, and `execFile` waits for that.
const OPEN_OUTPUT_LIMIT_MS = 5_000;
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

// `pull.rebase` makes even `--ff-only` refuse uncommitted changes, `merge.autoStash` can leave conflicts in them, and
// `--squash` in `branch.<name>.mergeOptions` stages the new commits' changes without moving the branch.
const PULL = ["pull", "--quiet", "--no-rebase", "--ff-only", "--no-autostash", "--no-squash"];
// `push.default=matching` pushes the other branches too, and leaves a new one out without an error.
const PUSH = ["-c", "push.default=simple", "-c", "push.autoSetupRemote=true", "push", "--quiet"];
// Without these flags, git replaces ignored files and can drop changes inside submodules, both without an error.
const SWITCH = ["switch", "--quiet", "--no-overwrite-ignore", "--no-recurse-submodules"];
// `apply.whitespace` can make `git stash push` fail after it has made its entry.
const STASH = ["-c", "apply.whitespace=nowarn", "stash"];

// Git would follow these to another repository, also when `gh` runs it.
export const CLEARED_GIT_VARIABLES = {
  GIT_DIR: undefined,
  GIT_COMMON_DIR: undefined,
  GIT_WORK_TREE: undefined,
  GIT_INDEX_FILE: undefined,
};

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
export class GitService implements IGitHandler, IHostService {
  private readonly timeoutMs: number;
  private readonly stop = new AbortController();
  private readonly turns = new Map<string, Promise<unknown>>();

  /** The limit applies to each git command, and an action can run several. */
  constructor(timeoutMs = 120_000) {
    this.timeoutMs = timeoutMs;
  }

  activate(): void {}

  /** Interrupts the running actions. `AppConnection` waits until they have ended. */
  dispose(): void {
    this.stop.abort();
  }

  /** Doesn't wait for a running action, and can show a state in the middle of one. */
  listChanges({ directory }: GitDirectoryParams): Promise<GitChanges> {
    return withReason(() => this.readChanges(openRepository(directory).root));
  }

  /** Doesn't wait for a running action. */
  listBranches({ directory }: GitDirectoryParams): Promise<GitBranchList> {
    return withReason(async () => {
      const { repository, root } = openRepository(directory);
      return parseBranches(await this.git(root, ...BRANCH_LIST), repository.remotes());
    });
  }

  stage({ directory, paths }: GitPathsParams): Promise<null> {
    return this.inTurn(directory, async ({ root }) => {
      await this.git(root, "--literal-pathspecs", "add", "--", paths);
      return null;
    });
  }

  unstage({ directory, paths }: GitPathsParams): Promise<null> {
    return this.inTurn(directory, async ({ root }) => {
      // `git restore --staged` fails before the first commit.
      await this.git(root, "--literal-pathspecs", "reset", "--quiet", "--", paths);
      return null;
    });
  }

  /**
   * Drops the unstaged changes for good, which deletes the files that `unstaged` has as `added`. A file that git
   * ignores afterwards stays, such as one that only an edited `.gitignore` made visible.
   */
  reject({ directory, paths }: GitPathsParams): Promise<null> {
    return this.inTurn(directory, async ({ root }) => {
      const added = pathsOf((await this.readChanges(root)).unstaged, "added");
      const toRestore = paths.filter((path) => !added.has(path));
      const toDelete = paths.filter((path) => added.has(path));
      // The restore goes first because it fails on an unknown path before it changes anything.
      if (toRestore.length > 0) {
        // With `submodule.recurse`, git would also drop what is staged inside a submodule.
        const restore = ["restore", "--worktree", "--no-recurse-submodules"];
        await this.git(root, "--literal-pathspecs", ...restore, "--", toRestore);
      }
      if (toDelete.length > 0) {
        // `git clean` skips files added with `git add --intent-to-add`.
        await this.git(root, "update-index", "--force-remove", "--", toDelete);
        await this.git(root, "--literal-pathspecs", "clean", "--force", "--quiet", "--", toDelete);
      }
      return null;
    });
  }

  commit({ directory, message }: GitCommitParams): Promise<null> {
    return this.inTurn(directory, async ({ root }) => {
      await this.git(root, "commit", "--quiet", `--message=${message}`);
      return null;
    });
  }

  /** Fails when both the branch and its remote have new commits. */
  pull({ directory }: GitDirectoryParams): Promise<null> {
    return this.inTurn(directory, async ({ root }) => {
      await this.git(root, ...PULL);
      return null;
    });
  }

  /** Pushes only the current branch, and publishes it when it has no upstream. */
  push({ directory }: GitDirectoryParams): Promise<null> {
    return this.inTurn(directory, async ({ root }) => {
      await this.git(root, ...PUSH);
      return null;
    });
  }

  /** Pulls, unless the branch is unpublished, and then pushes. */
  sync({ directory }: GitDirectoryParams): Promise<null> {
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
  checkout({ directory, branch, filesInTheWay }: GitCheckoutParams): Promise<GitCheckoutResult> {
    return this.inTurn(directory, async ({ root }) => {
      const result = await this.switchBranch(root, branch);
      if (result.outcome === "switched" || filesInTheWay === undefined) {
        return result;
      }

      const deleted = pathsOf((await this.readChanges(root)).staged, "deleted");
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
      // Read before the switch, because a hook or another worktree can stash during it.
      const [entry] = await this.readStash(root);
      await this.git(root, ...SWITCH, "--", branch);
      // `git stash push` can succeed without making an entry, and the newest one is then the user's.
      if (filesInTheWay === "stash" || entry === undefined || entry.id === entryBefore?.id) {
        return { outcome: "switched" };
      }
      if (filesInTheWay === "discard") {
        await this.git(root, "stash", "drop", await this.findEntry(root, entry.id));
        return { outcome: "switched" };
      }
      try {
        await this.git(root, ...STASH, "pop", await this.findEntry(root, entry.id));
        return { outcome: "switched" };
      } catch (error) {
        if (error instanceof FailedOperation) {
          return { outcome: "switched", mergeError: error.message };
        }
        throw error;
      }
    });
  }

  listStash({ directory }: GitDirectoryParams): Promise<GitStashList> {
    return this.inTurn(directory, async ({ root }) => ({ entries: await this.readStash(root) }));
  }

  dropStash({ directory, id }: GitStashParams): Promise<null> {
    return this.inTurn(directory, async ({ root }) => {
      await this.git(root, "stash", "drop", await this.findEntry(root, id));
      return null;
    });
  }

  /**
   * Merges the entry into the files and removes it. Conflicts are a failure too: the files have changed then. The entry
   * stays after each failure.
   */
  restoreStash({ directory, id }: GitStashParams): Promise<null> {
    return this.inTurn(directory, async ({ root }) => {
      await this.git(root, ...STASH, "pop", await this.findEntry(root, id));
      return null;
    });
  }

  private async readChanges(root: string): Promise<GitChanges> {
    return { root, ...parseStatus(await this.git(root, ...STATUS)) };
  }

  private async switchBranch(root: string, branch: string): Promise<GitCheckoutResult> {
    try {
      await this.git(root, ...SWITCH, "--", branch);
      return { outcome: "switched" };
    } catch (error) {
      const inTheWay = error instanceof FailedOperation ? parseFilesInTheWay(error.message) : [];
      if (inTheWay.length === 0) {
        throw error;
      }
      // A `post-checkout` hook that fails after the switch can also print lines that start with a tab.
      if ((await this.git(root, "branch", "--show-current")).trim() === branch) {
        throw error;
      }
      return { outcome: "blocked", inTheWay };
    }
  }

  private async findEntry(root: string, id: string): Promise<string> {
    const index = (await this.readStash(root)).findIndex((entry) => entry.id === id);
    if (index === -1) {
      throw new FailedOperation("notFound", "The stash no longer has this entry");
    }
    return `stash@{${index}}`;
  }

  private async readStash(root: string): Promise<GitStashEntry[]> {
    return parseStashList(await this.git(root, ...STASH_LIST));
  }

  private async git(root: string, ...args: (string | string[])[]): Promise<string> {
    const { signal } = this.stop;
    if (signal.aborted) {
      throw new FailedOperation("hostStopping", "The host is stopping");
    }
    const seconds = this.timeoutMs / 1000;
    return new Promise((resolve, reject) => {
      let openOutputTimeout: NodeJS.Timeout | undefined;
      const command = execFile(
        // `execFile`'s own limit stops only git and not its hooks, and SIGTERM makes some hooks lose unstaged changes.
        "timeout",
        ["--signal=INT", String(seconds), "git", ...args.flat()],
        {
          cwd: root,
          env: {
            ...process.env,
            ...CLEARED_GIT_VARIABLES,
            GIT_TERMINAL_PROMPT: "0",
          },
          maxBuffer: MAX_OUTPUT_BYTES,
          timeout: this.timeoutMs + OPEN_OUTPUT_LIMIT_MS,
          killSignal: "SIGINT",
        },
        (error, stdout, stderr) => {
          signal.removeEventListener("abort", interrupt);
          clearTimeout(openOutputTimeout);
          if (error === null) {
            resolve(stdout);
          } else if (error.code === TIMEOUT_EXIT_CODE) {
            reject(new FailedOperation("timedOut", `git didn't finish within ${seconds} seconds`));
          } else {
            // Git prints conflicts and "nothing to commit" on stdout. A code that is a string is Node's own error.
            const output = typeof error.code === "string" ? "" : `${stderr}${stdout}`.trim();
            const reason = output || error.message.trim();
            // Git names the user whose password it lacks, which is the token in `https://<token>@github.com/`.
            reject(new FailedOperation("other", removeCredentials(reason)));
          }
        },
      );

      // `execFile`'s own `signal` option doesn't wait for the hooks, which then can't restore the user's changes.
      function interrupt(): void {
        command.kill("SIGINT");
        openOutputTimeout = setTimeout(() => {
          command.stdout?.destroy();
          command.stderr?.destroy();
        }, OPEN_OUTPUT_LIMIT_MS);
      }
      signal.addEventListener("abort", interrupt);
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

function pathsOf(list: GitFileChange[], kind: GitChangeKind): Set<string> {
  return new Set(list.filter(({ change }) => change === kind).map(({ path }) => path));
}
