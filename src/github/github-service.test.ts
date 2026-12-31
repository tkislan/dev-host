import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fakeLogger } from "../common/fake-logger.ts";
import { GitHubService } from "./github-service.ts";

const TIMEOUT = { timeout: 10_000 };
const CLEARED_VARIABLES = {
  GIT_DIR: "/other/.git",
  GIT_COMMON_DIR: "/other/.git",
  GIT_WORK_TREE: "/other",
  GIT_INDEX_FILE: "/other/.git/index",
  GH_REPO: "other/repository",
  CLICOLOR_FORCE: "1",
  GH_FORCE_TTY: "1",
};
const ANY_VARIABLE = Object.keys(CLEARED_VARIABLES)
  .map((name) => `\${${name}+set}`)
  .join("");
const PRINTS_PULL_REQUEST = `
if [ -n "${ANY_VARIABLE}" ] || [ "$1 $2 $3 $#" != "pr view --json 4" ]; then
  echo "got a variable that must be cleared, or other arguments" >&2
  exit 1
fi
exec /bin/cat pull-request.json`;
const OUTPUT = {
  number: 7,
  url: "https://github.com/owner/repository/pull/7",
  state: "OPEN",
  isDraft: false,
  additions: 120,
  deletions: 30,
  changedFiles: 4,
  reviewDecision: "",
};

let root: string;
let programs: string;
let directory: string;
let logger: ReturnType<typeof fakeLogger>;
let service: GitHubService;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "dev-host-github-"));
  programs = join(root, "programs");
  directory = join(root, "checkout");
  mkdirSync(programs);
  mkdirSync(directory);
  process.env = { PATH: programs };
  logger = fakeLogger();
  service = new GitHubService(logger);
});

afterEach(() => {
  rmSync(root, { recursive: true });
});

await test(
  "reads each state and review status, whatever the host's environment",
  TIMEOUT,
  async () => {
    process.env = { ...process.env, ...CLEARED_VARIABLES };
    installGh(PRINTS_PULL_REQUEST);
    const pullRequest = {
      number: 7,
      url: "https://github.com/owner/repository/pull/7",
      additions: 120,
      deletions: 30,
      changedFiles: 4,
    };

    print({ ...OUTPUT, state: "OPEN", isDraft: true, reviewDecision: "REVIEW_REQUIRED" });
    assert.deepEqual(await service.readPullRequest({ directory }), {
      ...pullRequest,
      state: "draft",
      review: "required",
    });

    print({ ...OUTPUT, state: "OPEN", isDraft: false, reviewDecision: "CHANGES_REQUESTED" });
    assert.deepEqual(await service.readPullRequest({ directory }), {
      ...pullRequest,
      state: "open",
      review: "changesRequested",
    });

    print({ ...OUTPUT, state: "MERGED", isDraft: true, reviewDecision: "APPROVED" });
    assert.deepEqual(await service.readPullRequest({ directory }), {
      ...pullRequest,
      state: "merged",
      review: "approved",
    });

    print({ ...OUTPUT, state: "CLOSED", isDraft: true, reviewDecision: "" });
    assert.deepEqual(await service.readPullRequest({ directory }), {
      ...pullRequest,
      state: "closed",
      review: null,
    });
  },
);

await test("returns null and logs the reason when gh is missing or fails", TIMEOUT, async () => {
  assert.equal(await service.readPullRequest({ directory }), null);
  assert.match(loggedReason(), /gh ENOENT/);

  installGh('echo "no pull requests found" >&2; exit 1');
  assert.equal(await service.readPullRequest({ directory }), null);
  assert.match(loggedReason(), /no pull requests found/);
});

await test("returns null and logs the reason for unexpected output", TIMEOUT, async () => {
  installGh(PRINTS_PULL_REQUEST);
  print({ ...OUTPUT, changedFiles: "4" });

  assert.equal(await service.readPullRequest({ directory }), null);
  assert.match(loggedReason(), /\/changedFiles must be integer/);
});

function installGh(script: string): void {
  writeFileSync(join(programs, "gh"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
}

function print(output: object): void {
  writeFileSync(join(directory, "pull-request.json"), JSON.stringify(output));
}

function loggedReason(): string {
  return String(logger.debug.mock.calls.at(-1)?.arguments[1]?.error);
}
