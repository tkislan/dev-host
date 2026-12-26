# 0014: Change checkouts through the git command

- Status: Accepted
- Date: 2026-12-26

## Context

The host reads git through a library ([0008](0008-read-git-through-simple-git.md)). It should now change checkouts too:
stage, reject and commit files, pull, push, and switch branches. A failed action has to say why, and a failed switch
must not cost the user any changes.

## Decision

The host changes a checkout with the `git` command. The exit code says whether it worked, and the host passes on what
git prints without interpreting it. It still reads through the library, so 0008 holds.

- A commit takes only what is staged.
- A pull refuses when both sides have commits.
- A checkout always brings the uncommitted changes along, and undoes everything on a conflict. It refuses instead of
  overwriting or deleting a file that git doesn't track, ignored files included.
- Each command gets 2 minutes. It runs through coreutils' `timeout`, which then interrupts git and the hooks it
  started, as Ctrl-C does ([what other ways of stopping it do](../kb/git-command.md)).

## Alternatives

- **The library alone.** It needs no `git` on the machine, but version 1.2.0 has no stash, merge or rebase. Its
  asynchronous fetch and push accept no callbacks, so they can't ask for credentials.
- **Starting git in a process group of its own and interrupting that.** It needs no `timeout`, but more code.

## Consequences

- These actions need `git` and `timeout` on the machine. macOS doesn't have `timeout`. Publishing a new branch needs
  git 2.37, for `push.autoSetupRemote`.
- A hook that needs more than 2 minutes can't finish from the app, so its commit or push can't either.
- A hook that ignores Ctrl-C goes on after its action has failed.
- A checkout is refused in some cases that plain `git switch` allows, as when the target branch tracks a file that is
  ignored here, or after `git rm --cached` until that is committed.
- A checkout removes the mark `--assume-unchanged` from edited files, so they show up as modified afterwards.
- A pull replaces an ignored file that a new commit tracks, as plain `git pull` does.
- When the limit interrupts a switch, files of the target branch can stay behind, although the branch is the old one
  again.
- One action runs at a time, so a slow one delays those of other repositories.
- Linked worktrees share one stash, so a program that stashes in another worktree during a checkout can get in its way.
