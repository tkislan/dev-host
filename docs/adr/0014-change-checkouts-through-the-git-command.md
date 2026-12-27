# 0014: Change checkouts through the git command

- Status: Accepted
- Date: 2026-12-26

## Context

The host reads git through a library ([0008](0008-read-git-through-simple-git.md)). It should now change checkouts too:
stage, reject and commit files, pull, push, and switch branches. A failed action has to say why, and a switch must not
cost the user any changes that they didn't choose to discard.

## Decision

The host changes a checkout with the `git` command. The exit code says whether it worked, and the host passes on what
git prints without interpreting it, with these exceptions:

- It reads the changed files from `git status --porcelain=v2 -z`, a format that git keeps stable for scripts, and the
  stash from `git stash list`, in a format that the host sets.
- It takes the names of the files in the way of a switch from git's message, because `git switch` has no such format.
- It removes the user name and password from URLs.

The library still finds the repository, says whether a branch is published, and reads the branch and commit that the
host reports (0008).

The actions cover everyday work, not every state and setting that git has. For the rest, the user asks the agent in a
session or opens a terminal. They work like this:

- A commit takes only what is staged.
- A pull refuses when both sides have commits.
- Push and sync send only the current branch, whatever the user's `push.default` says.
- A checkout is a plain `git switch`, which leaves uncommitted changes as they are. When the branch would overwrite some
  of the changed, new or ignored files, git changes nothing, and the host returns their names. The user then picks what
  happens to those files, and only to those:
  - **Stash** puts them into git's stash. The host lists the stash, and restores or deletes an entry on request.
  - **Merge** combines them with the branch's versions. A conflict leaves markers in the file and a copy in the stash.
    A file that git didn't track can't be merged, so it stays in the stash. Either way the checkout has worked, and the
    host returns git's message with the result.
  - **Discard** deletes them for good.
- In one repository, with all its worktrees, one action runs at a time, because the worktrees share one stash. Listing
  the changes doesn't wait for a running action.
- Each command gets 2 minutes. It runs through coreutils' `timeout`, which then interrupts git and the hooks it
  started, as Ctrl-C does ([what other ways of stopping it do](../kb/git-command.md)).

## Alternatives

- **The library alone.** It needs no `git` on the machine, but version 1.2.0 has no stash, merge or rebase. Its
  asynchronous fetch and push accept no callbacks, so they can't ask for credentials.
- **Listing the changes through the library.** It parses nothing, and takes 0.4 ms in a small repository instead of 9,
  though as long with 20,000 files. But it can disagree with the command that then stages or rejects the files: it lists
  a Git LFS file as modified after only its time has changed, and every file outside a sparse checkout as deleted. A few
  of its lists failed during a checkout.
- **[`simple-git`](https://github.com/steveukx/git-js) 4.3.0, which runs the `git` command.** It is popular, maintained,
  and reads git's status correctly. It would save the few lines that split the output, but brings five dependencies, and
  its time limit stops only git and not the hooks. The packages that only parse the format are hardly used, or were
  last changed in 2023 or earlier.
- **Bringing all changes along through the stash, and undoing everything on a conflict.** The user never has to choose,
  but every switch then takes the detour, and `git stash` loses changes of its own
  ([in which cases](../kb/git-command.md)). Guarding against those and undoing a half-finished switch was most of the
  service's code.
- **`git switch --merge` and `--discard-changes`.** They take one command, but `--discard-changes` drops all changes and
  not only the files in the way. When something is staged, `--merge` refuses in git 2.43, though not in 2.56.
- **One queue for all repositories.** It is a few lines less, but a slow push in one project then holds up all others.
- **Starting git in a process group of its own and interrupting that.** It needs no `timeout`, but more code.

## Consequences

- The actions and the list of changes need `git` and `timeout` on the machine. macOS doesn't have `timeout`. Publishing
  a new branch needs git 2.37, for `push.autoSetupRemote`.
- A branch whose upstream has another name can't be pushed, such as one made with `git switch -c topic origin/main`. Git
  refuses that by default too.
- A hook that needs more than 2 minutes can't finish from the app. A commit or push that waits for it can't either, but
  the commit exists when it was a `post-commit` hook, although the action failed.
- When the names of the files in the way take more than about 4 KB, git cuts off its message, so the host can't know
  them all. The checkout then fails with git's message and changes nothing.
- A hook that ignores Ctrl-C goes on after its action has failed.
- Plain `git switch` itself changes some files without an error. A file deleted without staging comes back when the
  branch has another version of it, and staged changes can be lost when the branch has a file in place of their folder
  ([details](../kb/git-command.md)).
- The choice applies to the files that are in the way when it arrives, not to the list that the user saw. Discard can
  therefore delete a change that an agent has made since then.
- Merging refuses a file whose deletion or rename is staged, because git would drop the branch's changes to it without
  an error. Restoring such a file from the stash onto a branch that changed it still has that problem.
- None of the three choices works for an edited file marked `--assume-unchanged` or `--skip-worktree`, for a file that
  has replaced a tracked folder, for a staged submodule update, for an untracked repository, or while any file has been
  added with `git add -N`. The branch stays the old one, and nothing is lost, though other files in the way
  can be in the stash by then.
- A stash entry also holds what was staged in other files, so restoring it on another branch brings that too.
- Stash and merge bring back the files as they were on disk, and can lose what was only staged:
  - Changed files come back unstaged, and new ones staged if they were before. When a file was edited again after it
    was staged, its staged version is lost, as with `git stash pop` in a terminal.
  - Stash forgets a `git rm --cached`, and git tracks the file again. A file without another change isn't in the stash,
    and is gone from disk when the branch doesn't have it. The branch that was left still has its content.
- A checkout leaves submodules as they are, also with `submodule.recurse=true`. A submodule shows up as modified when
  the target branch has another commit of it.
- A list of the changes that takes more than 16 MB fails.
- A list of the changes can show a state in the middle of a running checkout. The app lists them again after each
  action.
- A failing `post-checkout` hook fails a checkout that is already made. Files that should have been merged or discarded
  are then still in the stash.
- Rejecting new files together with a change to `.gitignore` keeps those that the restored `.gitignore` ignores. When an
  agent has deleted `.gitignore`, rejecting everything therefore doesn't delete `.env`.
- A pull replaces an ignored file that a new commit tracks, as plain `git pull` does.
- When the limit interrupts a switch, files of the target branch can stay behind, although the branch is the old one.
- Linked worktrees share one stash, so the list also has the entries of the others. Another program that stashes in one
  of them during a checkout can get in its way.
