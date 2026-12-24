import { Repository } from "@napi-rs/simple-git";
import { EventEmitter } from "node:events";
import { readFileSync, watch, type FSWatcher, type WatchListener } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { GitStatus } from "./protocol/host-notification.schema.d.ts";

const HEAD_BRANCH_REGEX = /^ref: refs\/heads\/(.+)/;
// A read while a program is still changing the files can find the old commit, or none.
const SETTLE_MS = 100;

export type GitStatusWatcher = EventEmitter<{ change: [GitStatus | null] }> & {
  /** Reads the status now. What it finds isn't emitted as `change` afterwards. */
  read: () => GitStatus | null;
};

/**
 * Follows the checkout at or above `directory` until `signal` fires, and emits `change` with each new status. The status
 * is `null` outside a repository, and while the repository can't be read. Never throws.
 */
export function watchGitStatus(directory: string, signal: AbortSignal): GitStatusWatcher {
  const events = new EventEmitter<{ change: [GitStatus | null] }>();
  const report = (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Git status of ${directory}: ${message}`);
  };
  const repository = discover(directory, report);
  if (repository === undefined) {
    return Object.assign(events, { read: () => null });
  }

  const gitDirectory = resolve(repository.path());
  // Git keeps a linked worktree's own directory at `worktrees/<id>` in the shared one, which holds `refs`.
  const sharedDirectory = repository.isWorktree() ? resolve(gitDirectory, "../..") : gitDirectory;
  const heads = join(sharedDirectory, "refs", "heads");
  const readNow = () => readStatus(repository, report);
  let status: GitStatus | null = null;
  let branchWatcher: FSWatcher | undefined;
  let settling: NodeJS.Timeout | undefined;

  function watchNearest(folder: string, listener: WatchListener<string>): FSWatcher | undefined {
    try {
      return watch(folder, { signal }, listener).on("error", report);
    } catch (error) {
      if (hasCode(error, "ENOENT") && folder !== sharedDirectory) {
        return watchNearest(dirname(folder), listener);
      }
      report(error);
      return undefined;
    }
  }

  function update(): void {
    const found = readNow();
    branchWatcher?.close();
    let branch = found?.head === "branch" ? found.branch : undefined;
    // The library gives no name for a branch without a commit, and that branch's folder can exist already.
    if (found?.head === "unborn") {
      try {
        branch = HEAD_BRANCH_REGEX.exec(readFileSync(join(gitDirectory, "HEAD"), "utf8"))?.[1];
      } catch (error) {
        report(error);
      }
    }
    const folder = branch === undefined ? heads : dirname(join(heads, branch));
    branchWatcher = watchNearest(folder, settle);
    // A change made before the watch started causes no event.
    const next = readNow();
    if (!isDeepStrictEqual(next, status)) {
      status = next;
      events.emit("change", next);
    }
  }

  function settle(): void {
    clearTimeout(settling);
    settling = setTimeout(update, SETTLE_MS);
  }

  watchNearest(gitDirectory, (_event, filename) => {
    if (filename === "HEAD") {
      settle();
    }
  });
  update();
  signal.addEventListener("abort", () => clearTimeout(settling));
  return Object.assign(events, {
    read: () => {
      status = readNow();
      return status;
    },
  });
}

function discover(directory: string, report: (error: unknown) => void): Repository | undefined {
  try {
    return Repository.discover(directory);
  } catch (error) {
    if (!hasCode(error, "NotFound")) {
      report(error);
    }
    return undefined;
  }
}

function readStatus(repository: Repository, report: (error: unknown) => void): GitStatus | null {
  try {
    const head = repository.head();
    const commit = head.target();
    const branch = head.isBranch() ? head.shorthand() : undefined;
    if (commit === null || branch === null) {
      report(new Error("HEAD has no commit hash, or a branch name that isn't UTF-8"));
      return null;
    }
    return branch === undefined ? { head: "detached", commit } : { head: "branch", branch, commit };
  } catch (error) {
    if (hasCode(error, "UnbornBranch")) {
      return { head: "unborn" };
    }
    report(error);
    return null;
  }
}

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}
