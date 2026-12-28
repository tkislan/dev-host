# Changing a checkout with the `git` command

Tried on 2026-12-26 and 2026-12-27 on Ubuntu 24.04 with git 2.43.0, `timeout` from coreutils 9.4,
`@napi-rs/simple-git` 1.2.0, and Node 22.19.0 and 26.15.0, in new repositories without a user's or system's git
configuration.

## Listing changes

- **`git status --porcelain=v2 -z` prints names as they are**, each entry ending in a NUL byte, in a
  [format for scripts](https://git-scm.com/docs/git-status#_porcelain_format_version_2). Version 2 is the latest: git
  2.43.0 and 2.56.1 refuse `v3`. The order of tracked files is undefined.
- **Some of the user's settings still change it**, such as `status.showUntrackedFiles` and `status.renames`.
  `--untracked-files=all` and `--no-renames` override them. `status.showStash` adds a line that starts with `#`.
- **Without `--no-optional-locks`, it saves new file times in the index and locks it for that.** With lists running all
  the time, 14 of 150 `git add` failed because `index.lock` existed, and none with the flag.
- **After `git rm --cached <file>`, that file has two entries**, `1 D.` and `?`.
- **In version 1, `DD` can also mean a file without a conflict**, after `git rm --cached <file>`, `git add -N <file>`
  and deleting it. Version 2 has `1 DD` for it, and `u DD` for a conflict.
- **A file added with `git add -N` is `1 .A`.** `git clean --force -- <file>` skips it without an error, and
  `git restore` empties it. After `git update-index --force-remove` it is untracked. `git rm --cached` does that too, but
  takes its paths as patterns, and fails when the file has replaced a tracked folder.
- **The library's `statusesAsync` can give another list.** It lists a file with a `clean` filter, as in Git LFS, as
  modified when only its time has changed, and every file outside a sparse checkout as deleted. It leaves out names that
  aren't UTF-8, and has a file added with `git add -N` as staged and modified. It failed in 5 of about 7,800 lists
  during checkouts, also with the code `NotFound`, when a file disappeared while it read. `git status` failed in none of
  4,900.
- **Of the service's other commands, only `push` and `commit` have `--porcelain`.** `push` then prints the result for
  each branch, and `commit` commits nothing.

## Switching branches

Also tried with git 2.56.1, which leaves the files in the same state.

- **`git switch` leaves changes as they are** when the target branch has the same version of the file: staged, unstaged
  and new ones. Otherwise it changes nothing, exits with 1, and lists the files in the way, each on a line that starts
  with a tab. The tab isn't part of the translated text (`display_error_msgs` in git's `unpack-trees.c`). When an
  untracked folder is in the way, it lists the folder.
- **Git cuts each error message off after 4096 bytes**, in the middle of a file's name (`vreportf` in git's `usage.c`).
  Of 120 files in the way, it listed 88 and `packages/`, which looks like a folder.
- **It deletes files with only staged changes in a folder that the target branch has replaced with a file**, without an
  error. Of the files with unstaged changes in such a folder, it lists one per try.
- **It drops an unstaged deletion** of a file that differs on the target branch, whose version then appears.
- **It replaces an ignored file that the target branch tracks**, without an error. With `--no-overwrite-ignore` it
  refuses, also when both contents are the same. A pull replaces such a file too, and `git pull` has no option against
  it.
- **With `submodule.recurse=true`, it drops unstaged edits inside a submodule**, without an error, when the target
  branch has another commit of the submodule in which the edited files are the same. `--no-recurse-submodules` overrides
  the setting.
- **It refuses during a merge, rebase or cherry-pick**, and exits with 128, as for an unknown branch.
- **A failing `post-checkout` hook makes it exit with 1 after it has switched**, whatever the hook's own code. Files in
  the way give 1 too, and the hook can print the same message, as when it runs `git submodule update`.

## Stashing

- **`git stash list` prints descriptions in the encoding that `i18n.logOutputEncoding` sets**, or else
  `i18n.commitEncoding`. Our service reads UTF-8 and doesn't override them.
- **`git stash push` succeeds without making an entry** when there is nothing to stash, as after
  `git rm --cached <file>` and `git reset -- <file>`. A `git stash drop` after it then deletes an older entry.
- **`git stash push -- <paths>` also saves what is staged in other files**, but leaves those files as they are.
  Restoring the entry elsewhere brings those changes too.
- **`git stash push --all -- <path>` fails on a staged deletion**, after it has made its entry. After
  `git reset -- <path>` it works.
- **It fails while any file has been added with `git add -N`**, also when that file isn't among the paths.
- **It can fail after making its entry in other cases too**, as with a changed file in a folder it may not write to.
- **Without paths and `--all`, it deletes the untracked files in a folder that has replaced a tracked file**, ignored
  ones too. They aren't in the entry, and there is no error. `git stash push --all -- <path>` saves them.
- **It ends a merge, cherry-pick or revert in progress** without an error, and `git stash apply` doesn't bring that
  back. While conflicts are unresolved, it fails instead.
- **It overwrites an edited file marked `--assume-unchanged` without saving it**, when another change makes it stash.
  With paths, it leaves such a file alone.
- **After `git rm --cached <file>`, a stash, a switch and `git stash apply --index` delete that file from disk**,
  without an error, when its content is unchanged and the target branch holds exactly what is staged.
- **`apply.whitespace=error` makes `git stash push -- <paths>` fail** after it has made its entry, when a changed line
  ended in spaces in the last commit. With `fix`, it removes those spaces, so the file stays changed.
- **After a staged rename, `git stash pop` drops the target branch's changes to the file**, without a conflict, when the
  new file was left in place by `git stash push -- <old path>`. When both were stashed, they end up in the new file.
- **`git stash pop` restores only the version on disk of a file that was edited again after it was staged**, and
  deletes the entry with the staged version. `git switch --merge` does the same in git 2.56.1. `--index` restores both,
  but fails when `git stash push -- <paths>` has left another staged file in place.
- **`git stash pop` can't restore an untracked file over an existing one.** It restores the other changes, exits with an
  error, and keeps the entry.

## Pulling and pushing

- **`pull.rebase=true` makes `git pull --ff-only` refuse any staged or unstaged change**, also in files that the pull
  doesn't touch. `--no-rebase` overrides it.
- **`merge.autoStash=true` makes it stash the changes and apply them afterwards**, as `rebase.autoStash=true` does
  together with `pull.rebase=true`. On a conflict it still exits with 0, and leaves conflict markers in the file and an
  entry in the stash. `--no-autostash` overrides it.
- **`branch.<name>.mergeOptions=--squash` makes it stage the new commits' changes without moving the branch**, and exit
  with 0. `--no-squash` overrides it.
- `pull.ff=false` changes nothing, because `--ff-only` overrides it. When both sides have commits, `--ff-only` fails
  with each of these settings.
- **`Branch.upstream()` of the library is null once a fetch with `--prune` has noticed that the upstream was deleted**,
  as for a branch that was never published. Only the first still has `branch.<name>.merge` in the configuration, and
  `git push` creates its upstream again.
- **With `push.default=matching`, `git push` updates every branch that the remote already has**, and succeeds without
  publishing a new one, also with `push.autoSetupRemote=true`. A refspec in `remote.<name>.push` goes before both.

## Paths and output

- **Without paths, `git reset --` unstages everything, and `git clean --force --` deletes all untracked files** except
  those in untracked folders.
- **`git clean --force` skips an untracked repository, and `git restore --no-recurse-submodules` any change in a
  submodule**, without an error. With `submodule.recurse=true` and without that flag, `git restore` drops the edits
  inside the submodule, staged ones too.
- **`GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE` and `GIT_COMMON_DIR` in the environment lead `git` to another
  repository**, whatever folder it runs in. The library's `Repository.discover` ignores them. With `GIT_COMMON_DIR` set
  to another clone, a commit succeeds, but its objects are in that clone, and the branch points to a missing commit.
- `git restore --staged` fails before the first commit. `git reset -- <path>` works there.
- **`git merge` and `git stash apply` print conflicts on stdout**, and `git commit` its "nothing to commit", also with
  `--quiet`. In git 2.56.1, `git stash pop --quiet` no longer prints conflicts.
- **Git leaves the user name and password out of most URLs it prints, but its error `could not read Password for` has
  the user name.** That is the token in a remote such as `https://<token>@github.com/`, once the server answers 401.

## Stopping git

- **The `timeout` of `execFile` stops only git.** A `pre-commit` hook went on and staged a file after the commit had
  failed. The `git merge` that a pull had started went on too, and moved the branch.
- **The `signal` option of `execFile` doesn't wait for hooks.** It reports the end at once and closes git's output. A hook
  that restores the user's unstaged changes after an interrupt then died before it had. After `child.kill("SIGINT")`
  without that option, the callback came when the hook had finished. Tried on Node 26.15.1 with git 2.43.0.
- **`timeout --signal=INT` interrupts git and what it started**, and exits with 124. A hook that ignores the interrupt
  goes on, and `execFile` waits for it. `--kill-after` doesn't help, because `timeout` ends together with git.
- **`execFile` keeps waiting after git has ended while a background process of a hook holds git's output.** Its own
  `timeout` ends the wait, and it reports success if git had succeeded.
- **`execFile` also stops git when its output goes over `maxBuffer`**, with SIGTERM unless `killSignal` names another
  signal. `timeout` passes that signal on to git and its hooks.
- **SIGTERM to a hook run by pre-commit or lint-staged loses the unstaged changes**, which these tools put away while
  they run. After an interrupt they put them back.
- **An interrupt while git updates files leaves some of them updated** and the branch at its old commit. The next
  `git pull --ff-only` then refuses, because it takes them for the user's changes. Seen with a slow `smudge` filter.
