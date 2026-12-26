# Changing a checkout with the `git` command

Tried on 2026-12-26 on Ubuntu 24.04 with git 2.43.0, `timeout` from coreutils 9.4, `@napi-rs/simple-git` 1.2.0, and
Node 22.19.0 and 26.15.0, in new repositories without a user's or system's git configuration.

## Stashing and switching

- **`git stash push` succeeds without making an entry** when there is nothing to stash. Untracked files don't count.
- **It ends a merge, cherry-pick or revert in progress** without an error, and `git stash apply` doesn't bring that
  back. While conflicts are unresolved, it fails instead.
- **It deletes the untracked files in a folder that has replaced a tracked file**, ignored ones too, and an untracked
  file that has replaced a tracked folder. They aren't in the entry, and there is no error.
- **After `git rm --cached <file>`, a stash, a switch and `git stash apply --index` delete that file from disk**,
  without an error, when its content is unchanged and the target branch holds exactly what is staged. The file is kept
  when the target branch still has it, and otherwise the `apply` fails.
- **A staged submodule update alone makes no entry**, and `git reset --hard` drops it from the index.
- **`git stash push` can fail after it has made its entry**, as with a changed file in a folder it may not write to. The
  other changes are then only in the stash.
- **`git stash push` overwrites an edited file marked `--assume-unchanged` without saving it**, when another change
  makes it stash. `git update-index -q --really-refresh` removes the mark from edited files, so that they are stashed.
  Files marked `--skip-worktree` are left alone.
- **`apply.whitespace` applies to `git stash apply --index` and `pop --index`**: `fix` removes the spaces at the end of
  staged lines, and `error` refuses to restore them.
- **With `submodule.recurse=true`, `git reset --hard` drops the changes inside submodules**, which `git stash push`
  neither saves nor touches.
- **`git switch` replaces an ignored file that the target branch tracks**, without an error. With
  `--no-overwrite-ignore` it refuses, also when both contents are the same. A pull replaces such a file too, and
  `git pull` has no option against it.
- **A failing `post-checkout` hook makes `git switch` fail after it has switched.**
- **The library's `statusesAsync` leaves out the ignored files in an ignored folder that still has tracked files**, also
  with `includeIgnored`. The host's check before a checkout therefore doesn't see them.

## Pulling

- **`pull.rebase=true` makes `git pull --ff-only` refuse any staged or unstaged change**, also in files that the pull
  doesn't touch. `--no-rebase` overrides it.
- **`merge.autoStash=true` makes it stash the changes and apply them afterwards**, as `rebase.autoStash=true` does
  together with `pull.rebase=true`. On a conflict it still exits with 0, and leaves conflict markers in the file and an
  entry in the stash. `--no-autostash` overrides it.
- `pull.ff=false` changes nothing, because `--ff-only` overrides it. When both sides have commits, `--ff-only` fails
  with each of these settings.
- **`Branch.upstream()` of the library is null once a fetch with `--prune` has noticed that the upstream was deleted**,
  as for a branch that was never published. Only the first still has `branch.<name>.merge` in the configuration, and
  `git push` creates its upstream again.

## Paths and output

- **Without paths, `git reset --` unstages everything, and `git clean --force --` deletes all untracked files** except
  those in untracked folders.
- **`git clean --force` skips an untracked repository, and `git restore` a submodule's new commit**, without an error.
- `git restore --staged` fails before the first commit. `git reset -- <path>` works there.
- **`git merge` and `git stash apply` print conflicts on stdout**, and `git commit` its "nothing to commit", also with
  `--quiet`. A staged change that `git stash apply --index` can't apply is reported on stderr. In git 2.56.1,
  `git stash apply --quiet` no longer prints conflicts, only "Index was not unstashed."

## Stopping git

- **The `timeout` of `execFile` stops only git.** A `pre-commit` hook went on and staged a file after the commit had
  failed. The `git merge` that a pull had started went on too, and moved the branch.
- **`timeout --signal=INT` interrupts git and what it started**, and exits with 124. A hook that ignores the interrupt
  goes on, and `execFile` waits for it. `--kill-after` doesn't help, because `timeout` ends together with git.
- **`execFile` keeps waiting after git has ended while a background process of a hook holds git's output.** Its own
  `timeout` ends the wait, and it reports success if git had succeeded.
- **SIGTERM to a hook run by pre-commit or lint-staged loses the unstaged changes**, which these tools put away while
  they run. After an interrupt they put them back.
- **An interrupt while git updates files leaves some of them updated** and the branch at its old commit. The next
  `git pull --ff-only` then refuses, because it takes them for the user's changes. Seen with a slow `smudge` filter.
