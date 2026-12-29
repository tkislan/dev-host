import { Repository } from "@napi-rs/simple-git";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import type { GitBranchList, GitFileChange } from "../protocol/host-response.schema.d.ts";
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
import { commit, git, GIT_ENVIRONMENT, write } from "./run-git.ts";

const ODD_NAMES = [
  " leading",
  "trailing ",
  "two  spaces",
  "tab\tinside",
  "\ttab first",
  "line\nbreak",
  "\nline break first",
  "carriage\rreturn",
  '"quoted"',
  "it's",
  "back\\slash",
  "from -> to",
  "1 .M N... 100644 file",
  "u UU conflicted",
  "? untracked",
  "! ignored",
  "# branch.head",
  "u",
  "1",
  "-dash",
  "--option",
  "*",
  "[a-z]?",
  ":(top)magic",
  "#comment",
  "$HOME",
  "ünï",
  "e\u0301",
  "日本語",
  "😀",
  "x".repeat(255),
  "folder with space / inner",
];

const BRANCH_NAMES = [
  "feature/deep/name",
  "feature/HEAD",
  "heads/main",
  "origin/main",
  "refs/heads/main",
  "refs/remotes/origin/main",
  "-dash",
  "@",
  '"quoted"',
  "it's",
  "$HOME",
  "#comment",
  "%(HEAD)",
  "a|b",
  "no\u00a0break",
  "line\u2028separator",
  "ünï",
  "e\u0301",
  "日本語",
  "😀",
  "x".repeat(200),
];

let root: string;
let checkout: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "dev-host-git-output-"));
  checkout = join(root, "checkout");
  git(root, "init", "--quiet", "--initial-branch=main", checkout);
  commit(checkout, { file: "old", "folder/inner": "old" });
});

afterEach(() => {
  rmSync(root, { recursive: true });
});

const CHANGES: {
  title: string;
  change: () => void;
  codes: string[];
  staged?: string[];
  unstaged?: string[];
}[] = [
  { title: "no changes", change: () => {}, codes: [] },
  {
    title: "an edited file",
    change: () => write(checkout, { file: "new" }),
    codes: ["1 .M"],
    unstaged: ["modified file"],
  },
  {
    title: "an edited and staged file",
    change: () => stage({ file: "new" }),
    codes: ["1 M."],
    staged: ["modified file"],
  },
  {
    title: "a file that was edited again after it was staged",
    change: () => {
      stage({ file: "new" });
      write(checkout, { file: "newer" });
    },
    codes: ["1 MM"],
    staged: ["modified file"],
    unstaged: ["modified file"],
  },
  {
    title: "a file that was deleted after its edit was staged",
    change: () => {
      stage({ file: "new" });
      remove("file");
    },
    codes: ["1 MD"],
    staged: ["modified file"],
    unstaged: ["deleted file"],
  },
  {
    title: "a deleted file",
    change: () => remove("file"),
    codes: ["1 .D"],
    unstaged: ["deleted file"],
  },
  {
    title: "a staged deletion",
    change: () => git(checkout, "rm", "--quiet", "file"),
    codes: ["1 D."],
    staged: ["deleted file"],
  },
  {
    title: "a staged deletion of a file that still exists",
    change: () => git(checkout, "rm", "--quiet", "--cached", "file"),
    codes: ["1 D.", "?"],
    staged: ["deleted file"],
    unstaged: ["added file"],
  },
  {
    title: "a new file",
    change: () => write(checkout, { new: "new" }),
    codes: ["?"],
    unstaged: ["added new"],
  },
  {
    title: "a new and staged file",
    change: () => stage({ new: "new" }),
    codes: ["1 A."],
    staged: ["added new"],
  },
  {
    title: "a new file that was edited after it was staged",
    change: () => {
      stage({ new: "new" });
      write(checkout, { new: "newer" });
    },
    codes: ["1 AM"],
    staged: ["added new"],
    unstaged: ["modified new"],
  },
  {
    title: "a new file that was deleted after it was staged",
    change: () => {
      stage({ new: "new" });
      remove("new");
    },
    codes: ["1 AD"],
    staged: ["added new"],
    unstaged: ["deleted new"],
  },
  {
    title: "a new file added with --intent-to-add",
    change: () => {
      write(checkout, { new: "new" });
      git(checkout, "add", "--intent-to-add", "new");
    },
    codes: ["1 .A"],
    unstaged: ["added new"],
  },
  {
    title: "a staged deletion of a file added again with --intent-to-add",
    change: () => {
      git(checkout, "rm", "--quiet", "--cached", "file");
      git(checkout, "add", "--intent-to-add", "file");
    },
    codes: ["1 DA"],
    staged: ["deleted file"],
    unstaged: ["added file"],
  },
  {
    title: "a file deleted after --intent-to-add, not as a conflict",
    change: () => {
      git(checkout, "rm", "--quiet", "--cached", "file");
      git(checkout, "add", "--intent-to-add", "file");
      remove("file");
    },
    codes: ["1 DD"],
    staged: ["deleted file"],
    unstaged: ["deleted file"],
  },
  {
    title: "a file that became executable",
    change: () => chmodSync(join(checkout, "file"), 0o755),
    codes: ["1 .M"],
    unstaged: ["modified file"],
  },
  {
    title: "a file that became a symbolic link",
    change: () => replaceWithLink("file"),
    codes: ["1 .T"],
    unstaged: ["modified file"],
  },
  {
    title: "a staged symbolic link in place of a file",
    change: () => stageLink("file"),
    codes: ["1 T."],
    staged: ["modified file"],
  },
  {
    title: "an edited and staged file that became a symbolic link",
    change: () => {
      stage({ file: "new" });
      replaceWithLink("file");
    },
    codes: ["1 MT"],
    staged: ["modified file"],
    unstaged: ["modified file"],
  },
  {
    title: "a new and staged file that became a symbolic link",
    change: () => {
      stage({ new: "new" });
      replaceWithLink("new");
    },
    codes: ["1 AT"],
    staged: ["added new"],
    unstaged: ["modified new"],
  },
  {
    title: "a staged symbolic link that points elsewhere now",
    change: () => {
      stageLink("file");
      remove("file");
      symlinkSync("elsewhere", join(checkout, "file"));
    },
    codes: ["1 TM"],
    staged: ["modified file"],
    unstaged: ["modified file"],
  },
  {
    title: "a staged symbolic link that was deleted",
    change: () => {
      stageLink("file");
      remove("file");
    },
    codes: ["1 TD"],
    staged: ["modified file"],
    unstaged: ["deleted file"],
  },
  {
    title: "a staged symbolic link that became a file again",
    change: () => {
      stageLink("file");
      remove("file");
      write(checkout, { file: "new" });
    },
    codes: ["1 TT"],
    staged: ["modified file"],
    unstaged: ["modified file"],
  },
  {
    title: "a renamed file, as a deleted and a new one",
    change: () => {
      remove("file");
      write(checkout, { renamed: "old" });
    },
    codes: ["1 .D", "?"],
    unstaged: ["deleted file", "added renamed"],
  },
  {
    title: "a staged rename, as a deleted and a new file",
    change: () => git(checkout, "mv", "file", "renamed"),
    codes: ["1 D.", "1 A."],
    staged: ["deleted file", "added renamed"],
  },
  {
    title: "a file that a folder replaced",
    change: () => {
      remove("file");
      write(checkout, { "file/inner": "new" });
    },
    codes: ["1 .D", "?"],
    unstaged: ["deleted file", "added file/inner"],
  },
  {
    title: "a folder that a file replaced",
    change: () => {
      remove("folder");
      write(checkout, { folder: "new" });
    },
    codes: ["1 .D", "?"],
    unstaged: ["deleted folder/inner", "added folder"],
  },
  {
    title: "each file in a new folder, but no empty folder",
    change: () => {
      write(checkout, { "new/a": "new", "new/deep/b": "new" });
      mkdirSync(join(checkout, "empty"));
    },
    codes: ["?", "?"],
    unstaged: ["added new/a", "added new/deep/b"],
  },
  {
    title: "no ignored file, unless git tracks it",
    change: () => {
      write(checkout, { ".git/info/exclude": "file\nignored", file: "new", ignored: "new" });
    },
    codes: ["1 .M"],
    unstaged: ["modified file"],
  },
  {
    title: "a new repository inside the checkout, as one folder",
    change: () => {
      git(checkout, "init", "--quiet", "--initial-branch=main", "nested");
      commit(join(checkout, "nested"), { inner: "new" });
    },
    codes: ["?"],
    unstaged: ["added nested/"],
  },
  {
    title: "changes in several files, staged and tracked ones first",
    change: () => {
      stage({ "folder/inner": "new", z: "new" });
      write(checkout, { file: "new", a: "new" });
    },
    codes: ["1 .M", "1 M.", "1 A.", "?"],
    staged: ["modified folder/inner", "added z"],
    unstaged: ["modified file", "added a"],
  },
];

for (const { title, change, codes, staged = [], unstaged = [] } of CHANGES) {
  await test(`parseStatus lists ${title}`, () => {
    change();

    const printed = run(STATUS).stdout;

    assert.deepEqual(codesOf(printed), codes);
    assert.deepEqual(summary(parseStatus(printed)), { staged, unstaged, conflicted: [] });
  });
}

await test("parseStatus lists new files before the first commit", () => {
  git(checkout, "switch", "--quiet", "--orphan", "fresh");
  stage({ staged: "new" });
  write(checkout, { unstaged: "new" });

  const { stdout } = run(STATUS);

  assert.deepEqual(codesOf(stdout), ["1 A.", "?"]);
  assert.deepEqual(parseStatus(stdout), {
    staged: [{ path: "staged", change: "added" }],
    unstaged: [{ path: "unstaged", change: "added" }],
    conflicted: [],
  });
});

await test("parseStatus lists a submodule with any change inside as modified", () => {
  const source = join(root, "source");
  git(root, "init", "--quiet", "--initial-branch=main", source);
  commit(source, { inner: "old" });
  const add = ["submodule", "--quiet", "add", source];
  git(checkout, "-c", "protocol.file.allow=always", ...add, "edited");
  git(checkout, "-c", "protocol.file.allow=always", ...add, "extended");
  git(checkout, "-c", "protocol.file.allow=always", ...add, "moved");
  git(checkout, "-c", "protocol.file.allow=always", ...add, "unchanged");
  commit(checkout, {});
  write(checkout, { "edited/inner": "new", "extended/new": "new" });
  commit(join(checkout, "moved"), { inner: "new" });

  const { stdout } = run(STATUS);

  assert.deepEqual(codesOf(stdout), ["1 .M", "1 .M", "1 .M"]);
  assert.deepEqual(summary(parseStatus(stdout)), {
    staged: [],
    unstaged: ["modified edited", "modified extended", "modified moved"],
    conflicted: [],
  });
});

await test("parseStatus lists each kind of conflict only as a conflict", () => {
  const text = "a text that git recognizes after a rename";
  commit(checkout, { bothEdited: "old", weDeleted: "old", theyDeleted: "old", renamed: text });
  git(checkout, "switch", "--quiet", "--create", "topic");
  git(checkout, "rm", "--quiet", "theyDeleted");
  git(checkout, "mv", "renamed", "theirName");
  commit(checkout, { bothEdited: "theirs", weDeleted: "theirs", bothAdded: "theirs" });
  git(checkout, "switch", "--quiet", "main");
  git(checkout, "rm", "--quiet", "weDeleted");
  git(checkout, "mv", "renamed", "ourName");
  commit(checkout, { bothEdited: "ours", theyDeleted: "ours", bothAdded: "ours" });
  assert.throws(() => git(checkout, "merge", "--quiet", "topic"));
  stage({ "folder/inner": "new" });
  write(checkout, { file: "new" });

  const { stdout } = run(STATUS);

  assert.deepEqual(codesOf(stdout).toSorted(), [
    "1 .M",
    "1 M.",
    "u AA",
    "u AU",
    "u DD",
    "u DU",
    "u UA",
    "u UD",
    "u UU",
  ]);
  assert.deepEqual(summary(parseStatus(stdout)), {
    staged: ["modified folder/inner"],
    unstaged: ["modified file"],
    conflicted: [
      "bothAdded",
      "bothEdited",
      "ourName",
      "renamed",
      "theirName",
      "theyDeleted",
      "weDeleted",
    ],
  });
});

await test("parseStatus lists a resolved conflict as staged", () => {
  conflict("file");
  stage({ file: "resolved" });

  const { stdout } = run(STATUS);

  assert.deepEqual(codesOf(stdout), ["1 M."]);
  assert.deepEqual(summary(parseStatus(stdout)), {
    staged: ["modified file"],
    unstaged: [],
    conflicted: [],
  });
});

await test("parseStatus keeps odd names of new files", () => {
  write(checkout, contentFor(ODD_NAMES, "new"));

  const { staged, unstaged, conflicted } = summary(parseStatus(run(STATUS).stdout));

  assert.deepEqual(unstaged.toSorted(), ODD_NAMES.map((name) => `added ${name}`).toSorted());
  assert.deepEqual({ staged, conflicted }, { staged: [], conflicted: [] });
});

await test("parseStatus keeps odd names of staged and edited files", () => {
  stage(contentFor(ODD_NAMES, "staged"));
  write(checkout, contentFor(ODD_NAMES, "edited"));

  const { staged, unstaged, conflicted } = summary(parseStatus(run(STATUS).stdout));

  assert.deepEqual(staged.toSorted(), ODD_NAMES.map((name) => `added ${name}`).toSorted());
  assert.deepEqual(unstaged.toSorted(), ODD_NAMES.map((name) => `modified ${name}`).toSorted());
  assert.deepEqual(conflicted, []);
});

await test("parseStatus keeps odd names of files in conflict", () => {
  conflict(...ODD_NAMES);

  const { staged, unstaged, conflicted } = parseStatus(run(STATUS).stdout);

  assert.deepEqual(conflicted.toSorted(), ODD_NAMES.toSorted());
  assert.deepEqual({ staged, unstaged }, { staged: [], unstaged: [] });
});

await test("parseStatus reads the same with the user's settings for colors, columns and the status", () => {
  stashChange("stashed");
  git(checkout, "mv", "file", "renamed");
  write(checkout, { "new/ünï": "new" });
  for (const [name, value] of [
    ["color.status", "always"],
    ["color.ui", "always"],
    ["column.ui", "always"],
    ["status.branch", "true"],
    ["status.renames", "copies"],
    ["status.short", "true"],
    ["status.showStash", "true"],
    ["status.showUntrackedFiles", "no"],
  ] as const) {
    git(checkout, "config", name, value);
  }

  const { stdout } = run(STATUS);

  assert.deepEqual(codesOf(stdout), ["#", "1 D.", "1 A.", "?"]);
  assert.deepEqual(summary(parseStatus(stdout)), {
    staged: ["deleted file", "added renamed"],
    unstaged: ["added new/ünï"],
    conflicted: [],
  });
});

await test("parseStashList reads an empty stash", () => {
  const { stdout } = run(STASH_LIST);

  assert.equal(stdout, "");
  assert.deepEqual(parseStashList(stdout), []);
});

await test("parseStashList lists the newest entry first, with its full id", () => {
  const oldest = stashChange("oldest");
  const middle = stashChange("middle");
  const newest = stashChange("newest");

  const { stdout } = run(STASH_LIST);

  assert.equal(
    stdout,
    `${newest} On main: newest\n${middle} On main: middle\n${oldest} On main: oldest\n`,
  );
  assert.deepEqual(parseStashList(stdout), [
    { id: newest, description: "On main: newest" },
    { id: middle, description: "On main: middle" },
    { id: oldest, description: "On main: oldest" },
  ]);
});

await test("parseStashList reads an entry without a message", () => {
  const id = stashChange();
  const head = git(checkout, "rev-parse", "--short", "HEAD");

  assert.deepEqual(parseStashList(run(STASH_LIST).stdout), [
    { id, description: `WIP on main: ${head} change` },
  ]);
});

await test("parseStashList reads an entry without a description", () => {
  write(checkout, { file: "new" });
  const id = git(checkout, "stash", "create");
  git(checkout, "stash", "store", "--message=", id);

  const { stdout } = run(STASH_LIST);

  assert.equal(stdout, `${id} \n`);
  assert.deepEqual(parseStashList(stdout), [{ id, description: "" }]);
});

await test("parseStashList reads an entry from a detached HEAD", () => {
  git(checkout, "switch", "--quiet", "--detach");
  const id = stashChange("detached");

  assert.deepEqual(parseStashList(run(STASH_LIST).stdout), [
    { id, description: "On (no branch): detached" },
  ]);
});

for (const [message, description] of [
  ["stash@{0}: On main", "stash@{0}: On main"],
  ['"quoted" \\ %H %gs', '"quoted" \\ %H %gs'],
  ["ünï 日本語 😀", "ünï 日本語 😀"],
  // Git itself turns each run of white space into one space, and drops it at the end.
  ["two\nlines,\ttab,  spaces ", "two lines, tab, spaces"],
] as const) {
  await test(`parseStashList reads the message ${JSON.stringify(message)}`, () => {
    git(checkout, "switch", "--quiet", "--create", "feature/a-b");
    const id = stashChange(message);

    assert.deepEqual(parseStashList(run(STASH_LIST).stdout), [
      { id, description: `On feature/a-b: ${description}` },
    ]);
  });
}

await test("parseStashList reads the same with the user's settings for colors and the log", () => {
  const id = stashChange("message");
  for (const [name, value] of [
    ["color.ui", "always"],
    ["format.pretty", "fuller"],
    ["log.abbrevCommit", "true"],
    ["log.date", "raw"],
    ["log.decorate", "full"],
    ["log.showSignature", "true"],
  ] as const) {
    git(checkout, "config", name, value);
  }

  assert.deepEqual(parseStashList(run(STASH_LIST).stdout), [
    { id, description: "On main: message" },
  ]);
});

const BRANCHES: { title: string; arrange: () => void; expected: GitBranchList }[] = [
  {
    title: "a branch that only a remote has, without the remote's name",
    arrange: () => addRemote("origin", "topic"),
    expected: { current: "main", local: ["main"], remote: ["topic"] },
  },
  {
    title: "a branch that a remote has too, only as a local one",
    arrange: () => {
      addRemote("origin", "topic");
      git(checkout, "branch", "topic");
    },
    expected: { current: "main", local: ["main", "topic"], remote: [] },
  },
  {
    title: "a branch that two remotes have once",
    arrange: () => {
      addRemote("origin", "topic");
      addRemote("upstream", "topic");
    },
    expected: { current: "main", local: ["main"], remote: ["topic"] },
  },
  {
    title: "a branch of a remote with a slash in its name",
    arrange: () => {
      addRemote("team/alice", "topic");
      git(checkout, "remote", "set-head", "team/alice", "topic");
      git(checkout, "config", "remote.team.url", root);
    },
    expected: { current: "main", local: ["main"], remote: ["topic"] },
  },
  {
    title: "branches that share their names with tags",
    arrange: () => {
      addRemote("origin", "topic");
      git(checkout, "tag", "main");
      git(checkout, "tag", "origin/topic");
    },
    expected: { current: "main", local: ["main"], remote: ["topic"] },
  },
  {
    title: "no current branch for a detached HEAD",
    arrange: () => git(checkout, "switch", "--quiet", "--detach"),
    expected: { local: ["main"], remote: [] },
  },
  {
    title: "no current branch when that one has no commit yet",
    arrange: () => git(checkout, "switch", "--quiet", "--orphan", "fresh"),
    expected: { local: ["main"], remote: [] },
  },
  {
    title: "nothing before a repository's first commit",
    arrange: () => git(checkout, "update-ref", "-d", "HEAD"),
    expected: { local: [], remote: [] },
  },
];

for (const { title, arrange, expected } of BRANCHES) {
  await test(`parseBranches lists ${title}`, () => {
    arrange();

    const remotes = Repository.discover(checkout).remotes();
    assert.deepEqual(parseBranches(run(BRANCH_LIST).stdout, remotes), expected);
  });
}

await test("parseBranches leaves out a remote's HEAD", () => {
  addRemote("origin", "topic");
  git(checkout, "remote", "set-head", "origin", "topic");

  const { stdout } = run(BRANCH_LIST);

  assert.match(stdout, /^ {2}refs\/remotes\/origin\/HEAD$/m);
  assert.deepEqual(parseBranches(stdout, ["origin"]), {
    current: "main",
    local: ["main"],
    remote: ["topic"],
  });
});

await test("parseBranches keeps slashes and odd characters in names", () => {
  git(checkout, "switch", "--quiet", "--create", "current/ünï");
  for (const name of BRANCH_NAMES) {
    git(checkout, "update-ref", `refs/heads/${name}`, "HEAD");
    git(checkout, "update-ref", `refs/remotes/origin/remote/${name}`, "HEAD");
  }

  const { current, local, remote } = parseBranches(run(BRANCH_LIST).stdout, ["origin"]);

  assert.equal(current, "current/ünï");
  assert.deepEqual(local.toSorted(), [...BRANCH_NAMES, "current/ünï", "main"].toSorted());
  assert.deepEqual(remote.toSorted(), BRANCH_NAMES.map((name) => `remote/${name}`).toSorted());
});

await test("parseBranches takes the current branch from the worktree that git runs in", () => {
  const worktree = join(root, "worktree");
  git(checkout, "worktree", "add", "--quiet", "-b", "topic", worktree);

  const local = ["main", "topic"];
  assert.deepEqual(parseBranches(run(["-C", worktree, ...BRANCH_LIST]).stdout, []), {
    current: "topic",
    local,
    remote: [],
  });
  assert.deepEqual(parseBranches(run(BRANCH_LIST).stdout, []), {
    current: "main",
    local,
    remote: [],
  });
});

await test("parseBranches lists the branch with the latest commit first", () => {
  const branches = ["heads/a", "heads/b", "heads/c", "remotes/origin/d", "remotes/origin/e"];
  const commits = branches.map(
    (name, index) =>
      `commit refs/${name}\ncommitter Test <test@example.invalid> ${index + 1} +0000\ndata 0\n`,
  );
  run(["fast-import", "--quiet"], commits.join(""));

  assert.deepEqual(parseBranches(run(BRANCH_LIST).stdout, []), {
    current: "main",
    local: ["main", "c", "b", "a"],
    remote: ["e", "d"],
  });
});

await test("parseBranches reads the same with the user's settings for colors, columns and the order", () => {
  addRemote("origin", "topic");
  git(checkout, "branch", "other");
  for (const [name, value] of [
    ["branch.sort", "-refname"],
    ["color.branch", "always"],
    ["color.ui", "always"],
    ["column.branch", "always"],
    ["column.ui", "always"],
  ] as const) {
    git(checkout, "config", name, value);
  }

  assert.deepEqual(parseBranches(run(BRANCH_LIST).stdout, ["origin"]), {
    current: "main",
    local: ["main", "other"],
    remote: ["topic"],
  });
});

const CHANGED =
  "error: Your local changes to the following files would be overwritten by checkout:";
const UNTRACKED =
  "error: The following untracked working tree files would be overwritten by checkout:";
const REMOVED = "error: The following untracked working tree files would be removed by checkout:";
const FOLDERS = "error: Updating the following directories would lose untracked files in them:";
const FILES_IN_THE_WAY: {
  title: string;
  topic: Record<string, string>;
  change: () => void;
  messages: string[];
  expected: string[];
}[] = [
  {
    title: "an edited file",
    topic: { file: "topic" },
    change: () => write(checkout, { file: "mine" }),
    messages: [CHANGED],
    expected: ["file"],
  },
  {
    title: "a staged file",
    topic: { file: "topic" },
    change: () => stage({ file: "mine" }),
    messages: [CHANGED],
    expected: ["file"],
  },
  {
    title: "a new file",
    topic: { new: "topic" },
    change: () => write(checkout, { new: "mine" }),
    messages: [UNTRACKED],
    expected: ["new"],
  },
  {
    title: "an ignored file",
    topic: { ignored: "topic" },
    change: () => write(checkout, { ".git/info/exclude": "ignored", ignored: "mine" }),
    messages: [UNTRACKED],
    expected: ["ignored"],
  },
  {
    title: "a file in place of the branch's folder",
    topic: { "new/inner": "topic" },
    change: () => write(checkout, { new: "mine" }),
    messages: [UNTRACKED],
    expected: ["new"],
  },
  {
    title: "a new folder in place of the branch's file, as one folder",
    topic: { new: "topic" },
    change: () => write(checkout, { "new/a": "mine", "new/b": "mine" }),
    messages: [FOLDERS],
    expected: ["new"],
  },
  {
    title: "only the files that the branch would overwrite",
    topic: { file: "topic", new: "topic" },
    change: () => write(checkout, { file: "mine", new: "mine", "folder/inner": "mine", a: "mine" }),
    messages: [CHANGED, UNTRACKED],
    expected: ["file", "new"],
  },
  {
    title: "files from several messages",
    topic: { file: "topic", "folder/inner": "topic", folded: "topic", new: "topic", z: "topic" },
    change: () => {
      stage({ "folder/inner": "mine" });
      write(checkout, { file: "mine", "folded/a": "mine", new: "mine", z: "mine" });
    },
    messages: [CHANGED, CHANGED, FOLDERS, UNTRACKED],
    expected: ["folder/inner", "file", "folded", "new", "z"],
  },
  {
    title: "a file below a warning",
    topic: { file: "topic" },
    change: () => {
      git(checkout, "tag", "topic");
      write(checkout, { file: "mine" });
    },
    messages: ["warning: refname 'topic' is ambiguous.", CHANGED],
    expected: ["file"],
  },
];

for (const { title, topic, change, messages, expected } of FILES_IN_THE_WAY) {
  await test(`parseFilesInTheWay lists ${title}`, () => {
    commitOnBranch("topic", topic);
    change();

    const { stderr } = switchTo("topic");

    assert.deepEqual(stderr.match(/^(?:error|warning): .*$/gm), messages);
    assert.deepEqual(parseFilesInTheWay(stderr), expected);
  });
}

await test("parseFilesInTheWay lists an untracked file that the branch would remove", () => {
  git(checkout, "switch", "--quiet", "--create", "topic");
  git(checkout, "rm", "--quiet", "file");
  commit(checkout, {});
  git(checkout, "switch", "--quiet", "main");
  git(checkout, "rm", "--quiet", "--cached", "file");

  const { stderr } = switchTo("topic");

  assert.deepEqual(stderr.match(/^error: .*$/gm), [REMOVED]);
  assert.deepEqual(parseFilesInTheWay(stderr), ["file"]);
});

await test("parseFilesInTheWay keeps odd names as they are", () => {
  // Git prints a line break as it is and a carriage return as "?", so these names can't be read.
  const names = ODD_NAMES.filter((name) => !/[\n\r]/.test(name)).toSorted();
  commit(checkout, contentFor(names, "old"));
  commitOnBranch("topic", contentFor(names, "topic"));
  write(checkout, contentFor(names, "mine"));

  assert.deepEqual(parseFilesInTheWay(switchTo("topic").stderr).toSorted(), names);
});

await test("parseFilesInTheWay lists all files of a message below git's limit", () => {
  const names = manyNames(70, "x");
  commitOnBranch("topic", contentFor(names, "topic"));
  write(checkout, contentFor(names, "mine"));

  assert.deepEqual(parseFilesInTheWay(switchTo("topic").stderr), names);
});

for (const [title, count, letter] of [
  ["that git has cut off", 90, "x"],
  ["that reaches git's limit in bytes, but not in characters", 50, "ö"],
] as const) {
  await test(`parseFilesInTheWay lists nothing for a message ${title}`, () => {
    const names = manyNames(count, letter);
    commitOnBranch("topic", contentFor(names, "topic"));
    write(checkout, contentFor(names, "mine"));

    const { stderr } = switchTo("topic");

    assert(stderr.includes(`\t${names[0]}\n`));
    assert(!stderr.includes(`\t${names.at(-1)}\n`), "Git hasn't cut off the message");
    assert.deepEqual(parseFilesInTheWay(stderr), []);
  });
}

const OTHER_FAILURES: [title: string, arrange: () => void, message: RegExp][] = [
  ["an unknown branch", () => {}, /^fatal: invalid reference: topic\n$/],
  [
    "a branch that another worktree has",
    () => git(checkout, "worktree", "add", "--quiet", "-b", "topic", join(root, "worktree")),
    /^fatal: 'topic' is already /,
  ],
  ["a merge in progress", () => conflict("file"), /^fatal: cannot switch branch while merging\n/],
  [
    "a conflict",
    () => {
      conflict("file");
      git(checkout, "merge", "--quit");
    },
    /^error: you need to resolve your current index first\n/,
  ],
];

for (const [title, arrange, message] of OTHER_FAILURES) {
  await test(`parseFilesInTheWay lists nothing when ${title} stops the switch`, () => {
    arrange();

    const { stdout, stderr } = switchTo("topic");

    assert.match(stderr, message);
    assert.deepEqual(parseFilesInTheWay(`${stderr}${stdout}`), []);
  });
}

await test("removeCredentials removes a token from git's error", () => {
  const { stderr } = run(["credential", "fill"], "url=https://token@example.invalid\n\n");

  assert.match(stderr, /'https:\/\/token@example\.invalid'/);
  assert.equal(
    removeCredentials(stderr),
    "fatal: could not read Password for 'https://example.invalid': terminal prompts disabled\n",
  );
});

await test("removeCredentials removes user names and passwords from each URL", () => {
  git(checkout, "remote", "add", "a", "https://user:p@ss-w%40rd@example.invalid:8443/a.git");
  git(checkout, "remote", "add", "b", "ssh://git@example.invalid/b.git");

  assert.equal(
    removeCredentials(run(["remote", "--verbose"]).stdout),
    [
      "a\thttps://example.invalid:8443/a.git (fetch)",
      "a\thttps://example.invalid:8443/a.git (push)",
      "b\tssh://example.invalid/b.git (fetch)",
      "b\tssh://example.invalid/b.git (push)",
      "",
    ].join("\n"),
  );
});

await test("removeCredentials leaves URLs without credentials and other text alone", () => {
  git(checkout, "remote", "add", "a", "https://example.invalid/@scope/a.git");
  git(checkout, "remote", "add", "b", "https://example.invalid");
  git(checkout, "remote", "add", "c", "git@example.invalid:c.git");
  git(checkout, "remote", "add", "d", "/folder/user@example.invalid/d.git");
  const { stdout } = run(["remote", "--verbose"]);

  assert.equal(removeCredentials(stdout), stdout);
});

function run(args: string[], input = ""): { stdout: string; stderr: string } {
  const { error, stdout, stderr } = spawnSync("git", args, {
    cwd: checkout,
    env: { ...GIT_ENVIRONMENT, GIT_TERMINAL_PROMPT: "0" },
    encoding: "utf8",
    input,
    timeout: 10_000,
  });
  assert.ifError(error);
  return { stdout, stderr };
}

function switchTo(branch: string): { stdout: string; stderr: string } {
  return run(["switch", "--quiet", "--no-overwrite-ignore", branch]);
}

// Leaves out the modes and ids that git prints between these codes and the path.
function codesOf(output: string): string[] {
  return output.match(/(?<=^|\0)(?:[?#]|[1u] ..)/g) ?? [];
}

function summary({ staged, unstaged, conflicted }: ReturnType<typeof parseStatus>): {
  staged: string[];
  unstaged: string[];
  conflicted: string[];
} {
  const describe = ({ change, path }: GitFileChange) => `${change} ${path}`;
  return { staged: staged.map(describe), unstaged: unstaged.map(describe), conflicted };
}

function contentFor(names: readonly string[], content: string): Record<string, string> {
  return Object.fromEntries(names.map((name) => [name, content]));
}

function manyNames(count: number, letter: string): string[] {
  return Array.from({ length: count }, (_, index) => `${index + 100}-${letter.repeat(46)}`);
}

function stage(files: Record<string, string>): void {
  write(checkout, files);
  git(checkout, "--literal-pathspecs", "add", "--", ...Object.keys(files));
}

function remove(name: string): void {
  rmSync(join(checkout, name), { recursive: true });
}

function replaceWithLink(name: string): void {
  remove(name);
  symlinkSync("folder", join(checkout, name));
}

function stageLink(name: string): void {
  replaceWithLink(name);
  git(checkout, "add", name);
}

function commitOnBranch(branch: string, files: Record<string, string>): void {
  git(checkout, "switch", "--quiet", "--create", branch);
  commit(checkout, files);
  git(checkout, "switch", "--quiet", "-");
}

function addRemote(name: string, branch: string): void {
  const remote = join(root, name);
  git(root, "clone", "--quiet", checkout, remote);
  git(remote, "branch", branch);
  git(checkout, "remote", "add", name, remote);
  git(checkout, "fetch", "--quiet", name);
}

function conflict(...names: string[]): void {
  commit(checkout, contentFor(names, "base"));
  commitOnBranch("topic", contentFor(names, "theirs"));
  commit(checkout, contentFor(names, "ours"));
  assert.throws(() => git(checkout, "merge", "--quiet", "topic"));
}

function stashChange(message?: string): string {
  write(checkout, { file: `changed for ${message}` });
  const words = message === undefined ? [] : [`--message=${message}`];
  git(checkout, "stash", "push", "--quiet", ...words);
  return git(checkout, "rev-parse", "stash@{0}");
}
