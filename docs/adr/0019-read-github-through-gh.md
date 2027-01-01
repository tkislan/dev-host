# 0019: Read GitHub through the user's `gh`

- Status: Accepted, extended by
  [pi-mission-control's 0057](https://github.com/tkislan/pi-mission-control/blob/main/docs/adr/0057-read-a-branchs-pull-request.md),
  which says when the host looks up a pull request, and how it reaches the app
- Date: 2026-12-30

## Context

The host reads and changes git checkouts ([0008](0008-read-git-through-simple-git.md),
[0014](0014-change-checkouts-through-the-git-command.md)), but knows nothing about GitHub. It should now find the pull
request of a checkout's current branch, with its state, size and review status.

## Decision

- **The host reads GitHub with GitHub's command line tool `gh`**, as the user has installed it and signed it in. The
  host needs no GitHub token of its own. It checks what `gh` prints against a schema, and clears the environment
  variables that lead `gh` to another repository or change its output ([which ones](../kb/github-cli.md)).
- **GitHub is a service of its own**, `GitHubService` in `src/github/`, and not part of the git status. Git's state is
  local, and the host can watch it. GitHub's is remote, and changes without anything happening in the checkout.

## Alternatives

- **GitHub's API with a token of the host's own.** It needs no `gh` on the machine. But the host would have to store the
  token and keep it out of the sessions, whose commands run on the same machine as the same user.
- **Carrying the pull request in the git status message.** The app would get both together. But `GitStatusReporter`
  follows local files, and a pull request can be reviewed or merged without a change to any of them.

## Consequences

- There are no pull requests where `gh` isn't installed and signed in.
- The service returns `null` whenever `gh` gives no pull request, and logs the reason at `debug`. The app therefore
  can't tell a branch without a pull request from a `gh` that is missing or fails.
- Each lookup starts a process and takes about 0.6 seconds.
- Nothing calls the service yet. When to look up a pull request, and how it reaches the app, is
  [still open](../README.md#open-questions).
- Other forges, such as GitLab, aren't covered.
