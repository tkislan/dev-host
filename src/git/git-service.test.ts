import assert from "node:assert/strict";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import type { GitFileChange } from "../protocol/host-response.schema.d.ts";
import type { GitPathsParams } from "../protocol/server-message.schema.d.ts";
import { GitService } from "./git-service.ts";
import { commit, git, GIT_ENVIRONMENT, write } from "./run-git.ts";

const TIMEOUT = { timeout: 10_000 };

let root: string;
let remote: string;
let checkout: string;
let other: string;
let service: GitService;

beforeEach(() => {
  // The service passes the environment of its process on to git.
  process.env = GIT_ENVIRONMENT;
  root = mkdtempSync(join(tmpdir(), "dev-host-git-"));
  remote = join(root, "remote.git");
  checkout = join(root, "checkout");
  other = join(root, "other");
  const seed = join(root, "seed");
  git(root, "init", "--quiet", "--initial-branch=main", seed);
  commit(seed, { file: "old", staged: "old", unstaged: "old" });
  git(root, "clone", "--quiet", "--bare", seed, remote);
  git(root, "clone", "--quiet", remote, checkout);
  git(root, "clone", "--quiet", remote, other);
  service = new GitService();
});

afterEach(() => {
  rmSync(root, { recursive: true });
});

await test("lists, stages and unstages changed files from a subfolder", TIMEOUT, async () => {
  commit(checkout, { deleted: "old", "sub/file": "old" });
  remove("deleted");
  write(checkout, {
    "sub/file": "mine",
    "-new*": "old",
    "-new#": "mine",
    "new/a": "",
  });
  const directory = join(checkout, "sub");
  const paths: GitPathsParams["paths"] = ["deleted", "sub/file", "-new*"];

  let listed = await service.listChanges({ directory });
  assert.equal(listed.root, `${checkout}/`);
  assert.deepEqual(byPath(listed.staged), {});
  assert.deepEqual(byPath(listed.unstaged), {
    "-new#": "added",
    "-new*": "added",
    deleted: "deleted",
    "sub/file": "modified",
    "new/a": "added",
  });

  await service.stage({ directory, paths });
  assert.deepEqual(changes(), ["R  deleted -> -new*", "M  sub/file", "?? -new#", "?? new/a"]);
  write(checkout, { "sub/file": "later" });
  listed = await service.listChanges({ directory });
  assert.deepEqual(byPath(listed.staged), {
    "-new*": "added",
    deleted: "deleted",
    "sub/file": "modified",
  });
  assert.deepEqual(byPath(listed.unstaged), {
    "-new#": "added",
    "sub/file": "modified",
    "new/a": "added",
  });

  git(checkout, "add", "--all");
  await service.unstage({ directory, paths });
  assert.deepEqual(changes(), ["A  -new#", " D deleted", "A  new/a", " M sub/file", "?? -new*"]);
});

await test("reports a list of paths that is too long for git", TIMEOUT, async () => {
  const paths: GitPathsParams["paths"] = [
    "file",
    ...Array.from({ length: 1_000_000 }, () => "file"),
  ];

  await assert.rejects(service.stage({ directory: checkout, paths }), { reason: "other" });
});

await test("ignores a repository named in the host's environment", TIMEOUT, async () => {
  process.env = {
    ...GIT_ENVIRONMENT,
    GIT_DIR: join(other, ".git"),
    GIT_COMMON_DIR: join(other, ".git"),
    GIT_WORK_TREE: other,
    GIT_INDEX_FILE: join(other, ".git", "index"),
  };
  write(checkout, { file: "mine" });

  await service.stage({ directory: checkout, paths: ["file"] });
  await service.commit({ directory: checkout, message: "change" });

  assert.equal(git(checkout, "show", "HEAD:file"), "mine");
  assert.deepEqual(changes(), []);
});

await test("unstages before the first commit", TIMEOUT, async () => {
  const fresh = join(root, "fresh");
  git(root, "init", "--quiet", "--initial-branch=main", fresh);
  write(fresh, { file: "mine" });
  git(fresh, "add", "file");

  await service.unstage({ directory: fresh, paths: ["file"] });

  assert.deepEqual(changes(fresh), ["?? file"]);
});

await test("lists a conflict apart from the other changes", TIMEOUT, async () => {
  commitOnBranch("topic", { file: "topic", new: "topic" });
  commit(checkout, { file: "mine", new: "mine" });
  assert.throws(() => git(checkout, "merge", "--quiet", "topic"));
  changeStagedAndUnstaged();

  const { staged, unstaged, conflicted } = await service.listChanges({ directory: checkout });

  assert.deepEqual(
    { staged, unstaged, conflicted },
    {
      staged: [{ path: "staged", change: "modified" }],
      unstaged: [{ path: "unstaged", change: "modified" }],
      conflicted: ["file", "new"],
    },
  );
});

await test("lists changes without locking git's index", TIMEOUT, async () => {
  // A plain `git status` locks the index to save this new time in it.
  utimesSync(join(checkout, "file"), 1, 1);
  const index = read(".git/index");

  await service.listChanges({ directory: checkout });

  assert.equal(read(".git/index"), index);
});

await test("rejects unstaged changes and untracked files, not staged ones", TIMEOUT, async () => {
  commit(checkout, { "-a*": "old", "-a#": "old", deleted: "old", "-*/a": "old" });
  write(checkout, { "-a*": "staged" });
  git(checkout, "add", "--all");
  remove("deleted");
  remove("-*");
  write(checkout, { "-a*": "mine", "-a#": "mine", "-*": "", "-new#": "", "new/a": "" });

  await service.reject({ directory: checkout, paths: ["-a*", "deleted"] });
  assert.deepEqual(changes(), [" D -*/a", " M -a#", "M  -a*", "?? -*", "?? -new#", "?? new/a"]);
  assert.equal(read("-a*"), "staged");

  git(checkout, "add", "--intent-to-add", "new/a");
  await service.reject({ directory: checkout, paths: ["-*", "new/a"] });
  assert.deepEqual(changes(), [" D -*/a", " M -a#", "M  -a*", "?? -new#"]);
});

await test("rejects nothing when git doesn't know one of the paths", TIMEOUT, async () => {
  write(checkout, { file: "mine", new: "mine" });

  await assert.rejects(service.reject({ directory: checkout, paths: ["file", "new", "missing"] }), {
    reason: "other",
    message: /missing/,
  });

  assert.deepEqual(changes(), [" M file", "?? new"]);
  assert.equal(read("file"), "mine");
});

await test("keeps what is staged inside a submodule when it rejects paths", TIMEOUT, async () => {
  addSubmodule();
  write(checkout, { "sub/file": "mine", unstaged: "mine" });
  git(join(checkout, "sub"), "add", "file");

  await service.reject({ directory: checkout, paths: ["sub", "unstaged"] });

  assert.deepEqual(changes(join(checkout, "sub")), ["M  file"]);
  assert.equal(read("unstaged"), "old");
});

await test("commits only what is staged, and fails when nothing is", TIMEOUT, async () => {
  const message = "-x\n\n# kept\nlast";
  write(checkout, { file: "staged" });
  git(checkout, "add", "file");
  write(checkout, { file: "mine", unstaged: "mine" });

  await service.commit({ directory: checkout, message });

  assert.equal(git(checkout, "log", "-1", "--format=%B"), message);
  assert.equal(git(checkout, "show", "HEAD:file"), "staged");
  assert.deepEqual(changes(), [" M file", " M unstaged"]);

  await assert.rejects(service.commit({ directory: checkout, message }), {
    reason: "other",
    message: /no changes added to commit/,
  });
});

await test("pulls next to uncommitted changes, whatever the user's settings", TIMEOUT, async () => {
  commit(other, { file: "theirs" });
  git(other, "push", "--quiet");
  git(checkout, "config", "pull.rebase", "true");
  git(checkout, "config", "merge.autoStash", "true");
  git(checkout, "config", "branch.main.mergeOptions", "--squash");
  changeStagedAndUnstaged();

  await service.pull({ directory: checkout });

  assert.equal(commitOf(checkout, "HEAD"), commitOf(other, "HEAD"));
  assert.deepEqual(changes(), ["M  staged", " M unstaged"]);
});

await test("refuses to pull, sync and push when both sides have commits", TIMEOUT, async () => {
  commit(other, { file: "theirs" });
  git(other, "push", "--quiet");
  commit(checkout, { new: "mine" });
  const mine = commitOf(checkout, "HEAD");

  for (const [action, message] of [
    ["pull", /Not possible to fast-forward/],
    ["sync", /Not possible to fast-forward/],
    ["push", /\[rejected\]/],
  ] as const) {
    await assert.rejects(
      service[action]({ directory: checkout }),
      { reason: "other", message },
      action,
    );

    assert.equal(commitOf(checkout, "HEAD"), mine, action);
    assert.equal(commitOf(remote, "main"), commitOf(other, "HEAD"), action);
    assert.deepEqual(changes(), [], action);
  }
});

await test(
  "push and sync publish the current branch and its later commits, and no other",
  TIMEOUT,
  async () => {
    const main = commitOf(remote, "main");
    commit(checkout, { file: "mine" });
    // With this setting, git itself would push `main` and leave out a new branch.
    git(checkout, "config", "push.default", "matching");
    for (const action of ["push", "sync"] as const) {
      git(checkout, "switch", "--quiet", "--create", action);
      for (const content of ["first", "second"]) {
        commit(checkout, { [action]: content });

        await service[action]({ directory: checkout });

        assert.equal(commitOf(remote, action), commitOf(checkout, "HEAD"), `${action} ${content}`);
        assert.equal(commitOf(remote, "main"), main);
        assert.deepEqual(status(), [`## ${action}...origin/${action}`]);
      }
    }
  },
);

await test("sync doesn't recreate a branch that was deleted on the remote", TIMEOUT, async () => {
  git(checkout, "switch", "--quiet", "--create", "topic");
  git(checkout, "push", "--quiet", "--set-upstream", "origin", "topic");
  git(remote, "branch", "--quiet", "--delete", "--force", "topic");
  git(checkout, "fetch", "--quiet", "--prune");

  await assert.rejects(service.sync({ directory: checkout }), {
    reason: "other",
    message: /no such ref was fetched/,
  });

  assert.equal(git(remote, "branch", "--format=%(refname:short)"), "main");
});

await test("leaves a token in the remote's URL out of the message", TIMEOUT, async (t) => {
  const server = createServer((_request, response) => {
    response.writeHead(401, { "WWW-Authenticate": "Basic" }).end();
  });
  t.after(() => server.close());
  await once(server.listen(0, "127.0.0.1"), "listening");
  const address = server.address();
  assert(typeof address === "object" && address !== null);
  git(checkout, "remote", "set-url", "origin", `http://token@127.0.0.1:${address.port}/`);

  await assert.rejects(service.push({ directory: checkout }), {
    reason: "other",
    message: `fatal: could not read Password for 'http://127.0.0.1:${address.port}': terminal prompts disabled`,
  });
});

await test(
  "switches branches and leaves the uncommitted changes as they are",
  TIMEOUT,
  async () => {
    commitOnBranch("topic", { file: "topic" });
    changeStagedAndUnstaged();
    write(checkout, { new: "mine" });

    const result = await service.checkout({ directory: checkout, branch: "topic" });

    assert.deepEqual(result, { outcome: "switched" });
    assert.deepEqual(status(), ["## topic", "M  staged", " M unstaged", "?? new"]);
  },
);

await test("changes nothing when files are in the way, and lists them", TIMEOUT, async () => {
  changeFilesForCheckout();
  const before = state();

  const result = await service.checkout({ directory: checkout, branch: "topic" });

  assert(result.outcome === "blocked");
  assert.deepEqual(result.inTheWay.toSorted(), ["-new*", "file", "ignored", "moved*"]);
  assert.deepEqual(state(), before);
  assert.equal(read("ignored"), "mine");
});

await test("stashes the files in the way, and restores them later", TIMEOUT, async () => {
  const older = stashEntry();
  changeFilesForCheckout();
  const paths = ["-new*", "file", "ignored", "moved*"];
  // Makes a plain `git stash push -- file` fail, because a line in `file` ended in spaces.
  git(checkout, "config", "apply.whitespace", "error");

  const result = await service.checkout({
    directory: checkout,
    branch: "topic",
    filesInTheWay: "stash",
  });

  assert.deepEqual(result, { outcome: "switched" });
  assert.deepEqual(status(), ["## topic", "A  moved-here", "M  staged", " M unstaged", "?? -new#"]);
  assert.deepEqual(contents(paths), ["topic", "topic\n2\n3  \n", "topic", "topic"]);
  const { entries } = await service.listStash({ directory: checkout });
  const [entry, ...others] = entries;
  assert.equal(entry?.description, "On main: In the way of topic");
  assert.deepEqual(
    others.map(({ id }) => id),
    [older],
  );

  await service.checkout({ directory: checkout, branch: "main" });
  await service.restoreStash({ directory: checkout, id: entry.id });

  assert.deepEqual(contents(["file", "-new*", "ignored"]), ["1\n2\nmine\n", "mine", "mine"]);
  assert(!existsSync(join(checkout, "moved*")));
  assert.equal(stashes(), older);
});

await test("discards the files in the way, and nothing else", TIMEOUT, async () => {
  const older = stashEntry();
  changeFilesForCheckout();
  const paths = ["-new*", "file", "ignored", "moved*"];

  const result = await service.checkout({
    directory: checkout,
    branch: "topic",
    filesInTheWay: "discard",
  });

  assert.deepEqual(result, { outcome: "switched" });
  assert.deepEqual(status(), ["## topic", "A  moved-here", "M  staged", " M unstaged", "?? -new#"]);
  assert.deepEqual(contents(paths), ["topic", "topic\n2\n3  \n", "topic", "topic"]);
  assert.equal(stashes(), older);
});

await test("merges the files in the way into the branch's versions", TIMEOUT, async () => {
  commit(checkout, { file: "1\n2\n3\n" });
  commitOnBranch("topic", { file: "topic\n2\n3\n" });
  const older = stashEntry();
  changeStagedAndUnstaged();
  write(checkout, { file: "1\n2\nmine\n" });

  const result = await service.checkout({
    directory: checkout,
    branch: "topic",
    filesInTheWay: "merge",
  });

  assert.deepEqual(result, { outcome: "switched" });
  assert.deepEqual(status(), ["## topic", " M file", "M  staged", " M unstaged"]);
  assert.equal(read("file"), "topic\n2\nmine\n");
  assert.equal(stashes(), older);
});

await test("refuses to merge a staged rename before it changes anything", TIMEOUT, async () => {
  commitOnBranch("topic", { file: "topic" });
  git(checkout, "mv", "file", "renamed");
  const before = state();

  await assert.rejects(
    service.checkout({ directory: checkout, branch: "topic", filesInTheWay: "merge" }),
    {
      reason: "other",
      message: "Can't merge a staged deletion or rename: file",
    },
  );

  assert.deepEqual(state(), before);
});

await test("fails when git still refuses to switch, and discards nothing", TIMEOUT, async () => {
  commitOnBranch("topic", { file: "topic", unstaged: "topic" });
  write(checkout, { file: "mine", unstaged: "mine" });
  // Keeps git from stashing the file.
  git(checkout, "update-index", "--assume-unchanged", "unstaged");

  await assert.rejects(
    service.checkout({ directory: checkout, branch: "topic", filesInTheWay: "discard" }),
    { reason: "other", message: /overwritten by checkout:\n\tunstaged\n/ },
  );

  assert.equal(read("unstaged"), "mine");
  assert.equal(git(checkout, "show", "stash@{0}:file"), "mine");
});

await test("fails when a hook fails after the switch, whatever it prints", TIMEOUT, async () => {
  commitOnBranch("topic", { file: "topic" });
  write(checkout, { unstaged: "mine" });
  addHook("post-checkout", "printf 'Failed:\\n\\tunstaged\\n'; exit 1");

  await assert.rejects(service.checkout({ directory: checkout, branch: "topic" }), {
    reason: "other",
    message: "Failed:\n\tunstaged",
  });

  assert.deepEqual(status(), ["## topic", " M unstaged"]);
});

await test("changes nothing when git cuts off the list of files in the way", TIMEOUT, async () => {
  // Git's limit is in bytes, and "ö" has two.
  const names = Array.from({ length: 150 }, (_, index) => `kömponent-with-a-long-name-${index}`);
  const withContent = (content: string) => Object.fromEntries(names.map((name) => [name, content]));
  commit(checkout, withContent("old"));
  commitOnBranch("topic", withContent("topic"));
  write(checkout, withContent("mine"));
  const before = state();

  await assert.rejects(
    service.checkout({ directory: checkout, branch: "topic", filesInTheWay: "discard" }),
    { reason: "other", message: /overwritten by checkout/ },
  );

  assert.deepEqual(state(), before);
});

await test(
  "switches and names the files that it can't merge, and keeps a copy",
  TIMEOUT,
  async () => {
    commitOnBranch("topic", { file: "topic", new: "topic" });
    write(checkout, { file: "mine", new: "mine" });

    const result = await service.checkout({
      directory: checkout,
      branch: "topic",
      filesInTheWay: "merge",
    });

    assert(result.outcome === "switched");
    assert.match(result.mergeError ?? "", /new already exists/);
    assert.match(result.mergeError ?? "", /Merge conflict in file/);
    assert.deepEqual(status(), ["## topic", "UU file"]);
    assert.equal(git(checkout, "show", "stash@{0}:file"), "mine");
    assert.equal(git(checkout, "show", "stash@{0}^3:new"), "mine");
  },
);

await test("leaves the user's stash alone when it had nothing to stash", TIMEOUT, async () => {
  commitOnBranch("topic", { file: "topic" });
  const older = stashEntry();
  git(checkout, "rm", "--quiet", "--cached", "file");

  const result = await service.checkout({
    directory: checkout,
    branch: "topic",
    filesInTheWay: "discard",
  });

  assert.deepEqual(result, { outcome: "switched" });
  assert.equal(stashes(), older);
});

await test("takes only its own entry when a hook stashes too", TIMEOUT, async () => {
  commitOnBranch("topic", { file: "topic" });
  addHook("post-checkout", "git stash push --quiet --message=hook");

  for (const filesInTheWay of ["discard", "merge"] as const) {
    git(checkout, "switch", "--quiet", "main");
    write(checkout, { file: "topic", unstaged: "mine" });

    await service.checkout({ directory: checkout, branch: "topic", filesInTheWay });
  }

  assert.equal(git(checkout, "stash", "list", "--format=%gs"), "On topic: hook\nOn topic: hook");
});

await test("restores an older entry of the stash, but only once", TIMEOUT, async () => {
  const id = stashEntry();
  write(checkout, { unstaged: "mine" });
  git(checkout, "stash", "push", "--quiet");

  await service.restoreStash({ directory: checkout, id });

  assert.deepEqual(changes(), [" M file"]);
  await assert.rejects(service.restoreStash({ directory: checkout, id }), { reason: "notFound" });
  assert.deepEqual(changes(), [" M file"]);
});

await test("keeps an entry that it can't restore, and says first why", TIMEOUT, async () => {
  const id = stashEntry();
  write(checkout, { file: "mine" });

  await assert.rejects(service.restoreStash({ directory: checkout, id }), {
    reason: "other",
    message:
      /^error: Your local changes to the following files would be overwritten by merge:\n\tfile\n/,
  });

  assert.equal(read("file"), "mine");
  assert.equal(stashes(), id);
});

await test("deletes one entry of the stash", TIMEOUT, async () => {
  const older = stashEntry();
  write(checkout, { unstaged: "mine" });
  git(checkout, "stash", "push", "--quiet");
  const newer = commitOf(checkout, "stash@{0}");

  await service.dropStash({ directory: checkout, id: older });

  assert.equal(stashes(), newer);
  assert.deepEqual(changes(), []);
});

await test("checks out a branch that exists only on the remote", TIMEOUT, async () => {
  git(other, "push", "--quiet", "origin", "HEAD:topic");
  git(checkout, "fetch", "--quiet");

  await service.checkout({ directory: checkout, branch: "topic" });

  assert.deepEqual(status(), ["## topic...origin/topic"]);
});

await test("takes a branch name that starts with a dash for a branch", TIMEOUT, async () => {
  await assert.rejects(service.checkout({ directory: checkout, branch: "--detach" }), {
    reason: "other",
    message: /invalid reference: --detach/,
  });
});

await test("keeps the changes inside a submodule when it switches branches", TIMEOUT, async () => {
  addSubmodule();
  commit(join(checkout, "sub"), { staged: "topic" });
  commitOnBranch("topic", {});
  write(checkout, { "sub/file": "mine" });

  const result = await service.checkout({ directory: checkout, branch: "topic" });

  assert.deepEqual(result, { outcome: "switched" });
  assert.equal(read("sub/file"), "mine");
});

await test("refuses a checkout during a merge, which stays in progress", TIMEOUT, async () => {
  commitOnBranch("topic", { file: "topic" });
  commit(checkout, { file: "mine" });
  assert.throws(() => git(checkout, "merge", "--quiet", "topic"));
  write(checkout, { file: "both" });
  git(checkout, "add", "file");

  await assert.rejects(
    service.checkout({ directory: checkout, branch: "topic", filesInTheWay: "stash" }),
    {
      reason: "other",
      message: /cannot switch branch while merging/,
    },
  );

  assert.equal(commitOf(checkout, "MERGE_HEAD"), commitOf(checkout, "topic"));
  assert.deepEqual(status(), ["## main...origin/main [ahead 1]", "M  file"]);
});

await test(
  "interrupts a hanging commit before the next action in any worktree",
  TIMEOUT,
  async () => {
    service = new GitService(1_000);
    const worktree = join(root, "worktree");
    git(checkout, "worktree", "add", "--quiet", worktree);
    write(worktree, { unstaged: "mine" });
    // Ends with the checkout, so that it can't outlive a test that failed.
    addHook(
      "pre-commit",
      "trap 'touch ../interrupted; exit 1' INT; while [ -d .git ]; do sleep 0.1; done",
    );
    changeStagedAndUnstaged();

    const stopped = assert.rejects(service.commit({ directory: checkout, message: "change" }), {
      reason: "timedOut",
      message: "git didn't finish within 1 seconds",
    });
    await service.stage({ directory: worktree, paths: ["unstaged"] });

    assert(existsSync(join(root, "interrupted")), "The hook wasn't interrupted in time");
    await stopped;
    assert.equal(commitOf(checkout, "HEAD"), commitOf(remote, "main"));
    assert.deepEqual(changes(), ["M  staged", " M unstaged"]);
    assert.deepEqual(changes(worktree), ["M  unstaged"]);
  },
);

await test(
  "stops waiting for a hook that ignores the interrupt after 5 seconds",
  TIMEOUT,
  async (t) => {
    addHook("pre-commit", "trap '' INT; touch ../started; while [ -d .git ]; do sleep 0.1; done");
    changeStagedAndUnstaged();
    const stopped = assert.rejects(service.commit({ directory: checkout, message: "change" }), {
      reason: "other",
    });
    await t.waitFor(() => assert(existsSync(join(root, "started"))), { timeout: 5_000 });
    t.mock.timers.enable({ apis: ["setTimeout"] });

    service.dispose();
    t.mock.timers.tick(5_000);

    await stopped;
    assert.equal(commitOf(checkout, "HEAD"), commitOf(remote, "main"));
  },
);

await test("lists changes and acts in another repository during a commit", TIMEOUT, async () => {
  addHook("pre-commit", "while [ -d .git ] && [ ! -e ../finish ]; do sleep 0.1; done");
  changeStagedAndUnstaged();
  write(other, { file: "mine" });

  const committed = service.commit({ directory: checkout, message: "change" });
  const { staged } = await service.listChanges({ directory: checkout });
  const { current } = await service.listBranches({ directory: checkout });
  await service.stage({ directory: other, paths: ["file"] });

  assert.deepEqual(byPath(staged), { staged: "modified" });
  assert.equal(current, "main");
  assert.deepEqual(changes(other), ["M  file"]);
  write(root, { finish: "" });
  await committed;
});

await test(
  "interrupts an action with too much output, and leaves that out of the message",
  TIMEOUT,
  async (t) => {
    addHook(
      "pre-commit",
      "trap 'touch ../interrupted; exit 1' INT; head -c 17000000 /dev/zero; while [ -d .git ]; do sleep 0.1; done",
    );
    changeStagedAndUnstaged();

    await assert.rejects(service.commit({ directory: checkout, message: "change" }), {
      reason: "other",
      message: "stderr maxBuffer length exceeded",
    });

    await t.waitFor(() => assert(existsSync(join(root, "interrupted"))), { timeout: 5_000 });
  },
);

await test("reports a folder that isn't in a checkout", TIMEOUT, async () => {
  await assert.rejects(service.listChanges({ directory: root }), { reason: "notFound" });
  await assert.rejects(service.listChanges({ directory: remote }), { reason: "wrongType" });
  await assert.rejects(service.listBranches({ directory: root }), { reason: "notFound" });
  await assert.rejects(service.pull({ directory: root }), { reason: "notFound" });
});

function byPath(list: GitFileChange[]): Record<string, string> {
  return Object.fromEntries(list.map(({ path, change }) => [path, change]));
}

function remove(name: string): void {
  rmSync(join(checkout, name), { recursive: true });
}

function read(name: string): string {
  return readFileSync(join(checkout, name), "utf8");
}

function contents(names: string[]): string[] {
  return names.map(read);
}

function changeFilesForCheckout(): void {
  commit(checkout, { file: "1\n2\n3  \n", "moved*": "old" });
  commitOnBranch("topic", {
    file: "topic\n2\n3  \n",
    "moved*": "topic",
    "-new*": "topic",
    ignored: "topic",
  });
  write(checkout, { ".git/info/exclude": "ignored" });
  git(checkout, "mv", "moved*", "moved-here");
  changeStagedAndUnstaged();
  write(checkout, { file: "1\n2\nmine\n", "-new*": "mine", "-new#": "mine", ignored: "mine" });
}

function addSubmodule(): void {
  git(checkout, "-c", "protocol.file.allow=always", "submodule", "--quiet", "add", remote, "sub");
  commit(checkout, {});
  git(checkout, "config", "submodule.recurse", "true");
}

function changeStagedAndUnstaged(): void {
  write(checkout, { staged: "mine", unstaged: "mine" });
  git(checkout, "add", "staged");
}

function commitOnBranch(branch: string, files: Record<string, string>): void {
  git(checkout, "switch", "--quiet", "--create", branch);
  commit(checkout, files);
  git(checkout, "switch", "--quiet", "-");
}

function stashEntry(): string {
  write(checkout, { file: "stashed" });
  git(checkout, "stash", "push", "--quiet");
  return stashes();
}

function stashes(): string {
  return git(checkout, "stash", "list", "--format=%H");
}

function addHook(name: string, commands: string): void {
  const path = join(checkout, ".git", "hooks", name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `#!/bin/sh\n${commands}\n`, { mode: 0o755 });
}

function commitOf(directory: string, revision: string): string {
  return git(directory, "rev-parse", "--verify", revision);
}

function status(directory = checkout): string[] {
  const lines = git(directory, "status", "--porcelain", "--branch", "--untracked-files=all");
  return lines.split("\n");
}

function changes(directory = checkout): string[] {
  return status(directory).slice(1);
}

function state(): Record<string, unknown> {
  return {
    status: status(),
    commit: commitOf(checkout, "HEAD"),
    staged: git(checkout, "diff", "--cached"),
    unstaged: git(checkout, "diff"),
    stashes: stashes(),
  };
}
