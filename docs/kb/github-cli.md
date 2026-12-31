# Reading pull requests with `gh`

Tried on 2026-12-30 on Ubuntu 24.04 with `gh` 2.106.0, in this repository and in public ones on github.com.

## Which pull request it finds

- **`gh pr view --json <fields>` without a branch name finds the pull request of the current branch.** An open one goes
  first, otherwise it is the newest merged or closed one. The newest of two merged ones was seen; that an open one goes
  before a newer closed one is from the source (`findForRefs` in
  [`finder.go`](https://github.com/cli/cli/blob/v2.106.0/pkg/cmd/pr/shared/finder.go)).
- **It looks only at the 30 newest pull requests with that branch name, in any state and from any fork.** An open one
  behind them is missed: it then finds none, or a merged one of the same branch. Both were seen.
- **On the repository's own default branch, it finds only an open one.**
- **It finds a pull request from a fork only through git's settings**: `branch.<name>.merge` is
  `refs/pull/<number>/head`, or the branch is pushed to the fork. For that it takes the first of `@{push}`,
  `branch.<name>.pushRemote`, `remote.pushDefault` and `branch.<name>.remote` (`tryDetermineDefaultPushTarget` in
  [`find_refs_resolution.go`](https://github.com/cli/cli/blob/v2.106.0/pkg/cmd/pr/shared/find_refs_resolution.go)).
  Without them it finds none.
- **It goes by the branch's name, not by its commits.** A new branch with the name of one that was merged earlier gets
  the old pull request.
- **With a branch name, `gh pr view <branch>` doesn't find a pull request from a fork**, whatever those settings are.

## What it prints

- **The JSON is alone on stdout.** When `gh` detects a coding agent by its environment variables, such as `AI_AGENT`, it
  also prints a hint about `gh event listen` on stderr, but only for an open pull request.
- **`CLICOLOR_FORCE=1` and `GH_FORCE_TTY=1` put color codes into the JSON**, also when stdout is a pipe. `NO_COLOR=1`
  prevents that for `GH_FORCE_TTY`, but not for `CLICOLOR_FORCE` alone.
- **`state` is `OPEN`, `CLOSED` or `MERGED`.** A draft is `OPEN` with `isDraft: true`, and a draft that was closed keeps
  `isDraft: true`.
- **`reviewDecision` is `APPROVED`, `CHANGES_REQUESTED`, `REVIEW_REQUIRED`, or an empty string** for no decision.
- **A review that only comments doesn't change `reviewDecision`**, also when it comes after an approval.
- **An approval leaves `reviewDecision` empty where the branch's ruleset requires 0 approvals**, as in
  `oxc-project/oxc`.

## Exit codes and time

- **It exits with 4 when nobody is signed in, and with 1 for the other failures**: no pull request, no remote, no
  repository, no branch checked out, no network, and a token that GitHub refuses.
- **One call takes about 0.6 seconds** with the eight fields that the host reads.

## Environment variables

- **`gh` runs `git` itself, so `GIT_DIR` and `GIT_COMMON_DIR` lead it to another repository**, whatever folder it runs
  in. `GIT_WORK_TREE` and `GIT_INDEX_FILE` alone didn't change what it found.
- **`GH_REPO` goes before the checkout's own remotes.** `gh` then looks for the current branch in that repository.
- **With `GH_HOST` set, it fails when none of the checkout's remotes is on that host.** The host passes it on, because
  the user may have chosen a GitHub Enterprise server with it.

## Waiting for changes

- **`gh event listen` reports changes to a pull request as they happen, but is a preview.** GitHub answers 403 for an
  account that isn't enabled for it, seen with `gh event subscription list`. It has no event for a new pull request.
