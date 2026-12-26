import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { GitService } from "./git-service.ts";
import { git, GIT_ENVIRONMENT } from "./run-git.ts";
import type { FileChange, PathsParams } from "./types.ts";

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
    "-new*": "mine",
    "-new#": "mine",
    "new/a": "",
  });
  const directory = join(checkout, "sub");
  const paths: PathsParams["paths"] = ["deleted", "sub/file", "-new*"];

  let { staged, unstaged } = await service.listChanges({ directory });
  assert.deepEqual(byPath(staged), {});
  assert.deepEqual(byPath(unstaged), {
    "-new#": "added",
    "-new*": "added",
    deleted: "deleted",
    "sub/file": "modified",
    "new/a": "added",
  });

  await service.stage({ directory, paths });
  assert.deepEqual(changes(), ["A  -new*", "D  deleted", "M  sub/file", "?? -new#", "?? new/a"]);
  ({ staged, unstaged } = await service.listChanges({ directory }));
  assert.deepEqual(byPath(staged), {
    "-new*": "added",
    deleted: "deleted",
    "sub/file": "modified",
  });
  assert.deepEqual(byPath(unstaged), { "-new#": "added", "new/a": "added" });

  git(checkout, "add", "--all");
  await service.unstage({ directory, paths });
  assert.deepEqual(changes(), ["A  -new#", " D deleted", "A  new/a", " M sub/file", "?? -new*"]);
});

await test("unstages, and refuses a checkout, before the first commit", TIMEOUT, async () => {
  const fresh = join(root, "fresh");
  git(root, "init", "--quiet", "--initial-branch=main", fresh);
  write(fresh, { file: "mine" });
  git(fresh, "add", "file");

  await service.unstage({ directory: fresh, paths: ["file"] });

  assert.deepEqual(changes(fresh), ["?? file"]);
  await assert.rejects(service.checkout({ directory: fresh, branch: "topic" }), {
    reason: "other",
  });
});

await test("lists a conflict as one unstaged change", TIMEOUT, async () => {
  commitOnBranch("topic", { file: "topic" });
  commit(checkout, { file: "mine" });
  assert.throws(() => git(checkout, "merge", "--quiet", "topic"));

  assert.deepEqual(await service.listChanges({ directory: checkout }), {
    staged: [],
    unstaged: [{ path: "file", change: "conflicted" }],
  });
});

await test("rejects unstaged changes and untracked files, not staged ones", TIMEOUT, async () => {
  commit(checkout, { "-a*": "old", "-a#": "old", deleted: "old" });
  write(checkout, { "-a*": "staged" });
  git(checkout, "add", "--all");
  write(checkout, { "-a*": "mine", "-a#": "mine", "-new*": "", "-new#": "", "new/a": "" });
  remove("deleted");

  await service.reject({ directory: checkout, paths: ["-a*", "deleted"] });
  assert.deepEqual(changes(), [" M -a#", "M  -a*", "?? -new#", "?? -new*", "?? new/a"]);
  assert.equal(read("-a*"), "staged");

  await service.reject({ directory: checkout, paths: ["-new*", "new/a"] });
  assert.deepEqual(changes(), [" M -a#", "M  -a*", "?? -new#"]);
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

await test("push and sync publish a branch, and then its later commits", TIMEOUT, async () => {
  for (const action of ["push", "sync"] as const) {
    git(checkout, "switch", "--quiet", "--create", action);
    for (const content of ["first", "second"]) {
      commit(checkout, { [action]: content });

      await service[action]({ directory: checkout });

      assert.equal(commitOf(remote, action), commitOf(checkout, "HEAD"), `${action} ${content}`);
      assert.deepEqual(status(), [`## ${action}...origin/${action}`]);
    }
  }
});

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

await test("brings the changes to a branch that changed the same file", TIMEOUT, async () => {
  commit(checkout, { file: "1\n2\n3\n4\n5\n6\n7\n8\n9\n", "sub/moved": "old" });
  commitOnBranch("topic", { file: "topic\n2\n3\n4\n5\n6\n7\n8\n9\n" });
  const older = stashEntry();
  git(checkout, "config", "apply.whitespace", "fix");
  write(checkout, { file: "1\n2\n3\n4\nstaged  \n6\n7\n8\n9\n" });
  git(checkout, "add", "file");
  write(checkout, { file: "1\n2\n3\n4\nstaged  \n6\n7\n8\nunstaged\n", "sub/moved-here": "mine" });
  remove("sub/moved");

  await service.checkout({ directory: checkout, branch: "topic" });

  assert.deepEqual(status(), ["## topic", "MM file", " D sub/moved", "?? sub/moved-here"]);
  assert.equal(git(checkout, "show", ":file"), "topic\n2\n3\n4\nstaged  \n6\n7\n8\n9");
  assert.equal(read("file"), "topic\n2\n3\n4\nstaged  \n6\n7\n8\nunstaged\n");
  assert.equal(read("sub/moved-here"), "mine");
  assert.equal(stashes(), older);
});

await test("brings an edit that git was told to ignore", TIMEOUT, async () => {
  git(checkout, "branch", "topic");
  git(checkout, "update-index", "--assume-unchanged", "file");
  write(checkout, { file: "mine", unstaged: "mine" });

  await service.checkout({ directory: checkout, branch: "topic" });

  assert.deepEqual(status(), ["## topic", " M file", " M unstaged"]);
  assert.equal(read("file"), "mine");
});

await test("leaves the user's stash alone when it has nothing to bring", TIMEOUT, async () => {
  git(checkout, "branch", "topic");
  const older = stashEntry();

  await service.checkout({ directory: checkout, branch: "topic" });
  assert.deepEqual(status(), ["## topic"]);
  assert.equal(stashes(), older);

  await assert.rejects(service.checkout({ directory: checkout, branch: "missing" }), {
    reason: "other",
  });
  assert.deepEqual(status(), ["## topic"]);
  assert.equal(stashes(), older);
});

await test("checks out a branch that exists only on the remote", TIMEOUT, async () => {
  git(other, "push", "--quiet", "origin", "HEAD:topic");
  git(checkout, "fetch", "--quiet");

  await service.checkout({ directory: checkout, branch: "topic" });

  assert.deepEqual(status(), ["## topic...origin/topic"]);
});

for (const { from, start } of [
  { from: "a branch", start: "main" },
  { from: "a detached HEAD", start: "--detach" },
]) {
  await test(`undoes a failed checkout from ${from}`, TIMEOUT, async () => {
    commitOnBranch("changes-unstaged", { unstaged: "topic" });
    commitOnBranch("changes-staged", { staged: "topic" });
    commitOnBranch("has-new", { new: "topic" });
    git(checkout, "branch", "harmless");
    git(checkout, "switch", "--quiet", start);
    stashEntry();
    git(checkout, "config", "apply.whitespace", "error");
    write(checkout, { staged: "ends in spaces  \n", unstaged: "mine" });
    git(checkout, "add", "staged");
    write(checkout, { new: "mine" });
    const before = state();

    for (const [branch, message] of [
      ["changes-unstaged", /^The checkout was undone: .*Merge conflict in unstaged/s],
      ["changes-staged", /^The checkout was undone: .*staged: patch does not apply/s],
      ["has-new", /^The checkout was undone: .*overwritten by checkout:\s+new/s],
      ["--detach", /^The checkout was undone: .*invalid reference: --detach/s],
    ] as const) {
      await assert.rejects(
        service.checkout({ directory: checkout, branch }),
        { reason: "other", message },
        branch,
      );
      assert.deepEqual(state(), before, branch);
      assert.equal(read("new"), "mine", branch);
    }

    addHook("post-checkout", "echo refused; exit 1");
    await assert.rejects(service.checkout({ directory: checkout, branch: "harmless" }), {
      reason: "other",
      message: /^The checkout was undone: refused$/,
    });
    assert.deepEqual(state(), before);
  });
}

await test("keeps the changes inside a submodule when it undoes a checkout", TIMEOUT, async () => {
  git(checkout, "-c", "protocol.file.allow=always", "submodule", "--quiet", "add", remote, "sub");
  commit(checkout, {});
  commitOnBranch("topic", { unstaged: "topic" });
  git(checkout, "config", "submodule.recurse", "true");
  write(checkout, { "sub/file": "mine", unstaged: "mine" });

  await assert.rejects(service.checkout({ directory: checkout, branch: "topic" }), {
    reason: "other",
    message: /^The checkout was undone/,
  });

  assert.equal(read("sub/file"), "mine");
  assert.equal(read("unstaged"), "mine");
});

for (const [when, hook, commands] of [
  ["the undo fails", "post-checkout", "echo refused; touch .git/index.lock; exit 1"],
  ["stashing fails halfway", "reference-transaction", "touch .git/index.lock"],
] as const) {
  await test(`says that the changes are in the stash when ${when}`, TIMEOUT, async () => {
    git(checkout, "branch", "topic");
    write(checkout, { file: "mine" });
    addHook(hook, commands);

    await assert.rejects(service.checkout({ directory: checkout, branch: "topic" }), {
      reason: "other",
      message:
        /^The checkout failed: (refused|fatal:).*failed too: .*index\.lock.*The uncommitted changes are in git's stash\.$/s,
    });

    const entries = git(checkout, "stash", "list", "--format=%gs");
    assert.equal(entries, "On main: Changes brought to topic");
    assert.equal(git(checkout, "show", "stash@{0}:file"), "mine");
  });
}

for (const [what, kept, branch, arrange] of [
  ["an ignored file that the branch tracks", "ignored", "has-ignored", () => {}],
  ["a file in a folder that replaced a tracked file", "tool/new", "topic", () => remove("tool")],
  ["an ignored file in such a folder", "tool/ignored", "topic", () => remove("tool")],
  ["a file that replaced a tracked folder", "folder", "topic", () => remove("folder")],
  ["a file no longer tracked", ".env", "topic", () => commitAndUntrack(".env")],
  ["an ignored file no longer tracked", "tmp/a", "topic", () => commitAndUntrack("tmp/a")],
] as const) {
  await test(`refuses a checkout that would lose ${what}`, TIMEOUT, async () => {
    commit(checkout, { ignored: "theirs", tool: "old", "folder/file": "old" });
    git(checkout, "branch", "has-ignored");
    remove("ignored");
    commit(checkout, {});
    git(checkout, "branch", "topic");
    arrange();
    write(checkout, { ".git/info/exclude": "ignored\ntmp", [kept]: "mine" });
    const before = state();

    await assert.rejects(service.checkout({ directory: checkout, branch }), { reason: "other" });

    assert.deepEqual(state(), before);
    assert.equal(read(kept), "mine");
  });
}

await test("refuses a checkout during a merge, which stays in progress", TIMEOUT, async () => {
  commitOnBranch("topic", { file: "topic" });
  commit(checkout, { file: "mine" });
  assert.throws(() => git(checkout, "merge", "--quiet", "topic"));
  write(checkout, { file: "both" });
  git(checkout, "add", "file");

  await assert.rejects(service.checkout({ directory: checkout, branch: "topic" }), {
    reason: "other",
  });

  assert.equal(commitOf(checkout, "MERGE_HEAD"), commitOf(checkout, "topic"));
  assert.deepEqual(status(), ["## main...origin/main [ahead 1]", "M  file"]);
});

await test("interrupts a hanging commit and its hook before the next action", TIMEOUT, async () => {
  service = new GitService(1_000);
  // Ends with the checkout, so that it can't outlive a test that failed.
  addHook(
    "pre-commit",
    "trap 'touch ../interrupted; exit 1' INT; while [ -d .git ]; do sleep 0.1; done",
  );
  changeStagedAndUnstaged();

  const stopped = assert.rejects(service.commit({ directory: checkout, message: "change" }), {
    reason: "other",
    message: "git didn't finish within 1 seconds",
  });
  await service.stage({ directory: checkout, paths: ["unstaged"] });

  assert(existsSync(join(root, "interrupted")), "The hook wasn't interrupted in time");
  await stopped;
  assert.equal(commitOf(checkout, "HEAD"), commitOf(remote, "main"));
  assert.deepEqual(changes(), ["M  staged", "M  unstaged"]);
});

await test("reports a folder that isn't in a checkout", TIMEOUT, async () => {
  await assert.rejects(service.listChanges({ directory: root }), { reason: "notFound" });
  await assert.rejects(service.listChanges({ directory: remote }), { reason: "wrongType" });
});

function byPath(list: FileChange[]): Record<string, string> {
  return Object.fromEntries(list.map(({ path, change }) => [path, change]));
}

function write(directory: string, files: Record<string, string>): void {
  for (const [name, content] of Object.entries(files)) {
    const path = join(directory, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
}

function remove(name: string): void {
  rmSync(join(checkout, name), { recursive: true });
}

function commitAndUntrack(name: string): void {
  // Git deletes the file without an error only when its content is unchanged and the branch matches what is staged.
  commit(checkout, { [name]: "mine" });
  git(checkout, "rm", "--quiet", "--cached", name);
}

function read(name: string): string {
  return readFileSync(join(checkout, name), "utf8");
}

function changeStagedAndUnstaged(): void {
  write(checkout, { staged: "mine", unstaged: "mine" });
  git(checkout, "add", "staged");
}

function commit(directory: string, files: Record<string, string>): void {
  write(directory, files);
  git(directory, "add", "--all");
  git(directory, "commit", "--quiet", "--message=change");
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
