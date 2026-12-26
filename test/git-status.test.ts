import { Repository, Signature } from "@napi-rs/simple-git";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, mock, test, type Mock } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { IAppConnection } from "../src/connection/types.ts";
import { GitStatusReporter } from "../src/git/git-status-reporter.ts";
import type { GitStatus } from "../src/protocol/host-notification.schema.d.ts";
import { fakeLogger } from "./fake-logger.ts";

const TIMEOUT = { timeout: 10_000 };
const WAIT_LIMIT_MS = 5_000;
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
let events: IAppConnection["events"];
let send: Mock<IAppConnection["send"]>;
let app: IAppConnection;
let reporter: GitStatusReporter;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "dev-host-git-"));
  checkout = join(root, "checkout");
  git(root, "init", "--quiet", "--initial-branch=main", checkout);
  logger = fakeLogger();
  events = new EventEmitter();
  send = mock.fn<IAppConnection["send"]>();
  app = { events, send, handle: mock.fn<IAppConnection["handle"]>() };
  reporter = new GitStatusReporter({ directory: checkout }, app, logger);
});

afterEach(() => {
  reporter.dispose();
  rmSync(root, { recursive: true });
});

await test(
  "sends the status on each registration and after each new commit, branch, detached HEAD and deleted checkout, and logs what fails",
  TIMEOUT,
  async (t) => {
    reporter.activate();
    assert.deepEqual(sentOnRegistration(), { head: "unborn" });

    let status = await sentAfter("the first commit", () => commit(checkout));
    assert.deepEqual(status, { head: "branch", branch: "main", commit: headOf(checkout) });

    status = await sentAfter("the second commit", () => commit(checkout));
    const second = headOf(checkout);
    assert.deepEqual(status, { head: "branch", branch: "main", commit: second });

    status = await sentAfter("a new branch", () => {
      git(checkout, "switch", "--quiet", "--create", "a/b");
    });
    assert.deepEqual(status, { head: "branch", branch: "a/b", commit: second });

    // `git gc` deletes and recreates the branch's folder, and `git pack-refs` leaves it deleted.
    const reads = t.mock.method(Repository.prototype, "head");
    for (const cleanup of [["gc"], ["pack-refs", "--all"]]) {
      reads.mock.resetCalls();
      git(checkout, ...cleanup);
      await waitFor(() => reads.mock.callCount() >= 2, `a read after git ${cleanup[0]}`);

      status = await sentAfter(`a commit after git ${cleanup[0]}`, () => {
        commitWithLibrary(checkout);
      });
      assert.deepEqual(status, { head: "branch", branch: "a/b", commit: headOf(checkout) });
    }

    status = await sentAfter("detaching HEAD", () => {
      git(checkout, "switch", "--quiet", "--detach");
    });
    assert.deepEqual(status, { head: "detached", commit: headOf(checkout) });

    status = await sentAfter("deleting the checkout", () => {
      rmSync(checkout, { recursive: true });
    });
    assert.equal(status, null);
    assert.match(logger.error.mock.calls[0]?.arguments[0] ?? "", /NotFound/);
    assert.match(logger.error.mock.calls[1]?.arguments[0] ?? "", /ENOENT/);
    assert.equal(send.mock.callCount(), 8);
    assert.equal(sentOnRegistration(), null);
  },
);

await test(
  "follows a linked worktree, whose branches are in the shared git directory",
  TIMEOUT,
  async () => {
    commit(checkout);
    const worktree = join(root, "worktree");
    git(checkout, "worktree", "add", "--quiet", "-b", "c/d", worktree);
    reporter = new GitStatusReporter({ directory: worktree }, app, logger);
    reporter.activate();

    let status = await sentAfter("a commit in the worktree", () => {
      commitWithLibrary(worktree);
    });
    assert.deepEqual(status, { head: "branch", branch: "c/d", commit: headOf(worktree) });

    status = await sentAfter("detaching the worktree's HEAD", () => {
      git(worktree, "switch", "--quiet", "--detach");
    });
    assert.deepEqual(status, { head: "detached", commit: headOf(worktree) });
  },
);

await test(
  "sends the commits of a new branch whose folder another branch already made",
  TIMEOUT,
  async () => {
    commit(checkout);
    git(checkout, "branch", "docs/old");
    git(checkout, "switch", "--quiet", "--orphan", "docs/new");
    reporter.activate();
    assert.deepEqual(sentOnRegistration(), { head: "unborn" });

    let status = await sentAfter("the first commit", () => commit(checkout));
    assert.deepEqual(status, { head: "branch", branch: "docs/new", commit: headOf(checkout) });

    status = await sentAfter("the second commit", () => commit(checkout));
    assert.deepEqual(status, { head: "branch", branch: "docs/new", commit: headOf(checkout) });
  },
);

await test("sends no status for a repository that the library refuses to open", TIMEOUT, () => {
  git(checkout, "config", "core.repositoryformatversion", "1");
  git(checkout, "config", "extensions.refStorage", "reftable");

  reporter.activate();

  assert.equal(sentOnRegistration(), null);
  assert.match(logger.error.mock.calls[0]?.arguments[0] ?? "", /extensions\.refstorage/);
});

await test("sends no status when HEAD is damaged", TIMEOUT, () => {
  writeFileSync(join(checkout, ".git", "HEAD"), "damaged");

  reporter.activate();

  assert.equal(sentOnRegistration(), null);
});

await test(
  "ends its watches and a change that is still settling when disposed",
  TIMEOUT,
  async () => {
    reporter.activate();
    commit(checkout);
    await waitFor(() => countActive("Timeout") > 0, "the commit to start settling");

    reporter.dispose();

    assert.equal(countActive("Timeout"), 0);
    assert.equal(events.listenerCount("registered"), 0);
    await waitFor(() => countActive("FSEventWrap") === 0, "the file watches to end");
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

async function sentAfter(what: string, change: () => void): Promise<GitStatus | null> {
  const before = send.mock.callCount();
  change();
  await waitFor(() => send.mock.callCount() > before, `a status after ${what}`);
  return lastSent();
}

function sentOnRegistration(): GitStatus | null {
  send.mock.resetCalls();
  events.emit("registered");
  assert.equal(send.mock.callCount(), 1);
  return lastSent();
}

function lastSent(): GitStatus | null {
  const message = send.mock.calls.at(-1)?.arguments[0];
  assert(message?.method === "gitStatus");
  return message.params.status;
}

async function waitFor(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + WAIT_LIMIT_MS;
  while (!condition()) {
    assert(Date.now() < deadline, `Timed out waiting for ${what}`);
    await delay(10);
  }
}
