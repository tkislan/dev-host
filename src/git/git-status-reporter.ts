import { Repository } from "@napi-rs/simple-git";
import { readFileSync, watch, type FSWatcher, type WatchListener } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { IHostService, ILogger } from "../common/types.ts";
import type { IAppConnection } from "../connection/types.ts";
import type { GitStatus } from "../protocol/host-notification.schema.d.ts";
import type { IGitStatusOptions } from "./types.ts";

const HEAD_BRANCH_REGEX = /^ref: refs\/heads\/(.+)/;
// A read while a program is still changing the files can find the old commit, or none.
const SETTLE_MS = 100;

interface Checkout {
  repository: Repository;
  gitDirectory: string;
  sharedDirectory: string;
}

/** Sends the git status on each registration and after each change. */
export class GitStatusReporter implements IHostService {
  private readonly directory: string;
  private readonly app: IAppConnection;
  private readonly logger: ILogger;
  private status: GitStatus | null = null;
  private headWatcher: FSWatcher | undefined;
  private branchWatcher: FSWatcher | undefined;
  private settling: NodeJS.Timeout | undefined;

  constructor({ directory }: IGitStatusOptions, app: IAppConnection, logger: ILogger) {
    this.directory = directory;
    this.app = app;
    this.logger = logger;
  }

  activate(): void {
    this.app.events.on("registered", this.send);
    const repository = discover(this.directory, this.logFailure);
    if (repository === undefined) {
      return;
    }

    const gitDirectory = resolve(repository.path());
    // Git keeps a linked worktree's own directory at `worktrees/<id>` in the shared one, which holds `refs`.
    const sharedDirectory = repository.isWorktree() ? resolve(gitDirectory, "../..") : gitDirectory;
    const checkout = { repository, gitDirectory, sharedDirectory };
    this.headWatcher = this.watchNearest(gitDirectory, sharedDirectory, (_event, filename) => {
      if (filename === "HEAD") {
        this.settle(checkout);
      }
    });
    this.update(checkout);
  }

  dispose(): void {
    this.app.events.off("registered", this.send);
    this.headWatcher?.close();
    this.branchWatcher?.close();
    clearTimeout(this.settling);
  }

  private watchNearest(
    folder: string,
    sharedDirectory: string,
    listener: WatchListener<string>,
  ): FSWatcher | undefined {
    try {
      return watch(folder, listener).on("error", this.logFailure);
    } catch (error) {
      if (hasCode(error, "ENOENT") && folder !== sharedDirectory) {
        return this.watchNearest(dirname(folder), sharedDirectory, listener);
      }
      this.logFailure(error);
      return undefined;
    }
  }

  private update(checkout: Checkout): void {
    const { repository, gitDirectory, sharedDirectory } = checkout;
    const found = readStatus(repository, this.logFailure);
    this.branchWatcher?.close();
    let branch = found?.head === "branch" ? found.branch : undefined;
    // The library gives no name for a branch without a commit, and that branch's folder can exist already.
    if (found?.head === "unborn") {
      try {
        branch = HEAD_BRANCH_REGEX.exec(readFileSync(join(gitDirectory, "HEAD"), "utf8"))?.[1];
      } catch (error) {
        this.logFailure(error);
      }
    }
    const heads = join(sharedDirectory, "refs", "heads");
    const folder = branch === undefined ? heads : dirname(join(heads, branch));
    this.branchWatcher = this.watchNearest(folder, sharedDirectory, () => this.settle(checkout));
    // A change made before the watch started causes no event.
    const next = readStatus(repository, this.logFailure);
    if (!isDeepStrictEqual(next, this.status)) {
      this.status = next;
      this.send();
    }
  }

  private settle(checkout: Checkout): void {
    clearTimeout(this.settling);
    this.settling = setTimeout(() => this.update(checkout), SETTLE_MS);
  }

  private readonly send = (): void => {
    this.app.send({ jsonrpc: "2.0", method: "gitStatus", params: { status: this.status } });
  };

  private readonly logFailure = (error: unknown): void => {
    const message = error instanceof Error ? error.message : String(error);
    this.logger.error(`Git status of ${this.directory}: ${message}`);
  };
}

function discover(directory: string, logFailure: (error: unknown) => void): Repository | undefined {
  try {
    return Repository.discover(directory);
  } catch (error) {
    logFailure(error);
    return undefined;
  }
}

function readStatus(
  repository: Repository,
  logFailure: (error: unknown) => void,
): GitStatus | null {
  try {
    const head = repository.head();
    const commit = head.target();
    const branch = head.isBranch() ? head.shorthand() : undefined;
    if (commit === null || branch === null) {
      logFailure(new Error("HEAD has no commit hash, or a branch name that isn't UTF-8"));
      return null;
    }
    return branch === undefined ? { head: "detached", commit } : { head: "branch", branch, commit };
  } catch (error) {
    if (hasCode(error, "UnbornBranch")) {
      return { head: "unborn" };
    }
    logFailure(error);
    return null;
  }
}

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}
