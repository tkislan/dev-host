# Reading and watching a git checkout

Seen on 2026-12-23 on Linux with git 2.43.0, gitui 0.28.1, several git libraries, Node 22.19.0 and 26.15, and
`@napi-rs/simple-git` 1.2.0, and on 2026-12-24 on Ubuntu 24.04 with the same git, Node and library.
`test/git-status.test.ts` covers what `src/git-status.ts` relies on.

## Git's files

- `HEAD` in the git directory names the branch, or the commit when detached, and `refs/heads/<branch>` holds the
  branch's commit. Whichever program changes the checkout, it changes these.
- In a linked worktree, `refs` isn't in the worktree's own git directory but in the shared one, whose relative path is
  in the file `commondir`. Git always keeps a worktree's own directory at `worktrees/<id>` in the shared one, so the
  host takes the folder two levels up: the same path as `git rev-parse --git-common-dir` for worktrees of a plain
  checkout, a bare repository, a submodule and a repository with `--separate-git-dir`, also after `git worktree move`.
- Programs replace these files, so a watch on the file itself reports only the first change. A watch on its folder
  reports all of them.
- The branch's file is missing before the first commit and after `git gc`. For a branch such as `a/b`, its folder can be
  missing too, as after `git pack-refs --all`. `git gc` deletes and recreates that folder, which silently ends a watch
  on it.
- A read during a change can find the old commit or none. A read 100 ms after the last event almost always finds the new
  one, and otherwise the next event corrects it.
- `git commit` causes no event named `HEAD` in the git directory, only ones on `HEAD.lock`.
- A commit made through libgit2 writes nothing in the git directory itself, so only a watch on the branch's folder sees
  it.
- In a linked worktree, `git commit` writes `index` and `COMMIT_EDITMSG` in the worktree's own git directory. A watch on
  that folder therefore seems to follow commits, but misses one made through libgit2.
- On Linux, deleting a watched folder gives `rename` events and no `error`.

## `@napi-rs/simple-git`

It wraps the C library libgit2, comes as a prebuilt binary, and works without `git` on `PATH`.

- `Repository.discover(directory)` finds the repository at or above a directory. `path()` is its git directory, also in
  a linked worktree, where `isWorktree()` is true. One `Repository` object keeps returning the current state.
- `head()` returns a reference. `isBranch()` is false when HEAD is detached, `shorthand()` is the branch, and `target()`
  is the full commit hash. Its calls are synchronous, and one read takes about 0.02 ms.
- Errors have a `code`: `NotFound` from `discover` without a repository, and `UnbornBranch` from `head` before the first
  commit.
- The name of the unborn branch is only in the error's text: no call reads what `HEAD` names without resolving it.
- `GitErrorCode` can't be imported under `verbatimModuleSyntax`, which `tsconfig.json` sets. Check `"code" in error`
  and compare it with the string.
- With a damaged `HEAD`, `discover` still succeeds and `head()` throws.
- With `extensions.refStorage` set, as in a `reftable` repository, `discover` throws `unsupported extension name`. Tried
  by setting it by hand: git 2.43.0 can't create such a repository.

## A change the host misses

On an unborn branch the host doesn't know the branch's name, so it watches `refs/heads`. When the branch's folder
already exists, as after `git switch --orphan docs/new` next to `docs/old`, commits on it cause no event there. The host
keeps reporting `unborn` until `HEAD` changes or it registers again.
