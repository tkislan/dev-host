import { Repository, Signature } from "@napi-rs/simple-git";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { GitStatusWatcher } from "../src/git/git-status-watcher.ts";
import type { GitStatus } from "../src/protocol/host-notification.schema.d.ts";
import { fakeLogger } from "./fake-logger.ts";

const TIMEOUT = { timeout: 10_000 };
const WAIT_MS = 5_000;
const IDENTITY = { name: "Test", email: "test@example.invalid" };
// An inherited GIT_DIR would point git at another repository.
const GIT_ENVIRONMENT = {
  PATH: process.env.PATH,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: IDENTITY.name,
  GIT_AUTHOR_EMAIL: IDENTITY.email,
  GIT_COMMITTER_NAME: IDENTITY.name,
  GIT_COMMITTER_EMAIL: IDENTITY.email,
};

let root: string;
let checkout: string;
let logger: ReturnType<typeof fakeLogger>;
let watcher: GitStatusWatcher;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "dev-host-git-"));
  checkout = join(root, "checkout");
  git(root, "init", "--quiet", "--initial-branch=main", checkout);
  logger = fakeLogger();
  watcher = new GitStatusWatcher({ directory: checkout }, logger);
});

afterEach(() => {
  watcher.dispose();
  rmSync(root, { recursive: true });
});

await test(
  "announces each new commit, branch, detached HEAD and deleted checkout, and logs what fails",
  TIMEOUT,
  async (t) => {
    watcher.activate();
    const changes = t.mock.fn();
    watcher.events.on("change", changes);
    assert.deepEqual(watcher.read(), { head: "unborn" });

    let status = await announced(watcher, "the first commit", () => commit(checkout));
    assert.deepEqual(status, { head: "branch", branch: "main", commit: headOf(checkout) });

    status = await announced(watcher, "the second commit", () => commit(checkout));
    const second = headOf(checkout);
    assert.deepEqual(status, { head: "branch", branch: "main", commit: second });

    status = await announced(watcher, "a new branch", () => {
      git(checkout, "switch", "--quiet", "--create", "a/b");
    });
    assert.deepEqual(status, { head: "branch", branch: "a/b", commit: second });

    commit(checkout);
    assert.deepEqual(watcher.read(), { head: "branch", branch: "a/b", commit: headOf(checkout) });

    // `git gc` deletes and recreates the branch's folder, and `git pack-refs` leaves it deleted.
    const reads = t.mock.method(Repository.prototype, "head");
    for (const cleanup of [["gc"], ["pack-refs", "--all"]]) {
      reads.mock.resetCalls();
      git(checkout, ...cleanup);
      await until(() => reads.mock.callCount() >= 2, `a read after git ${cleanup[0]}`);

      status = await announced(watcher, `a commit after git ${cleanup[0]}`, () => {
        commitWithLibrary(checkout);
      });
      assert.deepEqual(status, { head: "branch", branch: "a/b", commit: headOf(checkout) });
    }

    status = await announced(watcher, "detaching HEAD", () => {
      git(checkout, "switch", "--quiet", "--detach");
    });
    assert.deepEqual(status, { head: "detached", commit: headOf(checkout) });

    status = await announced(watcher, "deleting the checkout", () => {
      rmSync(checkout, { recursive: true });
    });
    assert.equal(status, null);
    assert.match(logger.error.mock.calls[0]?.arguments[0] ?? "", /NotFound/);
    assert.match(logger.error.mock.calls[1]?.arguments[0] ?? "", /ENOENT/);
    assert.equal(changes.mock.callCount(), 7);
  },
);

await test(
  "follows a linked worktree, whose branches are in the shared git directory",
  TIMEOUT,
  async () => {
    commit(checkout);
    const worktree = join(root, "worktree");
    git(checkout, "worktree", "add", "--quiet", "-b", "c/d", worktree);
    watcher = new GitStatusWatcher({ directory: worktree }, logger);
    watcher.activate();

    let status = await announced(watcher, "a commit in the worktree", () => {
      commitWithLibrary(worktree);
    });
    assert.deepEqual(status, { head: "branch", branch: "c/d", commit: headOf(worktree) });

    status = await announced(watcher, "detaching the worktree's HEAD", () => {
      git(worktree, "switch", "--quiet", "--detach");
    });
    assert.deepEqual(status, { head: "detached", commit: headOf(worktree) });
  },
);

await test(
  "announces the commits of a new branch whose folder another branch already made",
  TIMEOUT,
  async () => {
    commit(checkout);
    git(checkout, "branch", "docs/old");
    git(checkout, "switch", "--quiet", "--orphan", "docs/new");
    watcher.activate();
    assert.deepEqual(watcher.read(), { head: "unborn" });

    let status = await announced(watcher, "the first commit", () => commit(checkout));
    assert.deepEqual(status, { head: "branch", branch: "docs/new", commit: headOf(checkout) });

    status = await announced(watcher, "the second commit", () => commit(checkout));
    assert.deepEqual(status, { head: "branch", branch: "docs/new", commit: headOf(checkout) });
  },
);

await test("reports no status for a repository that the library refuses to open", TIMEOUT, () => {
  git(checkout, "config", "core.repositoryformatversion", "1");
  git(checkout, "config", "extensions.refStorage", "reftable");

  watcher.activate();

  assert.equal(watcher.read(), null);
  assert.match(logger.error.mock.calls[0]?.arguments[0] ?? "", /extensions\.refstorage/);
});

await test(
  "ends its watches and a change that is still settling when disposed",
  TIMEOUT,
  async () => {
    watcher.activate();
    commit(checkout);
    await until(() => countActive("Timeout") > 0, "the commit to start settling");

    watcher.dispose();

    assert.equal(countActive("Timeout"), 0);
    await until(() => countActive("FSEventWrap") === 0, "the file watches to end");
  },
);

function countActive(resource: string): number {
  return process.getActiveResourcesInfo().filter((active) => active === resource).length;
}

function git(directory: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd: directory,
    env: GIT_ENVIRONMENT,
    encoding: "utf8",
  }).trim();
}

function commit(directory: string): void {
  git(directory, "commit", "--quiet", "--allow-empty", "--message=change");
}

/** Unlike `git`, the library writes nothing in the git directory itself, so only the branch's watch can see it. */
function commitWithLibrary(directory: string): void {
  const repository = Repository.discover(directory);
  const signature = Signature.now(IDENTITY.name, IDENTITY.email);
  const head = repository.head();
  const parent = head.target();
  assert(parent !== null);
  repository.commit("HEAD", signature, signature, "change", head.peelToTree(), [parent]);
}

function headOf(directory: string): string {
  return git(directory, "rev-parse", "HEAD");
}

async function announced(
  watcher: GitStatusWatcher,
  what: string,
  change: () => void,
): Promise<GitStatus | null> {
  const next = Promise.withResolvers<GitStatus | null>();
  const timeout = setTimeout(() => {
    next.reject(new Error(`No status was announced after ${what}`));
  }, WAIT_MS);
  watcher.events.once("change", next.resolve);
  change();
  try {
    return await next.promise;
  } finally {
    clearTimeout(timeout);
  }
}

async function until(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + WAIT_MS;
  while (!condition()) {
    assert(Date.now() < deadline, `Timed out waiting for ${what}`);
    await delay(10);
  }
}
