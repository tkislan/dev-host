# 0008: Read git through @napi-rs/simple-git

- Status: Accepted, extended by [0014](0014-change-checkouts-through-the-git-command.md), which changes checkouts and
  lists their changes with the `git` command
- Date: 2026-12-24

## Context

The host tells the app the branch and commit of the git checkout it was started in, and tells it again whenever they
change. It has to work on Ubuntu 24.04, which has git 2.43.0.

## Decision

The host reads git through [`@napi-rs/simple-git`](https://github.com/Brooooooklyn/simple-git), which wraps the C
library libgit2 and comes as a prebuilt binary. It returns typed values and errors with codes, so the host parses no
command's output, and it works on a machine without `git` installed. Watching for changes is the host's own code
([git's files and the library](../kb/git-status.md)).

## Alternatives

- **Running the `git` command and reading its output.** No dependency, but the host would need `git` installed and have
  to parse what it prints.
- **[`isomorphic-git`](https://github.com/isomorphic-git/isomorphic-git) 1.45.16.** The most used of these packages,
  and pure JavaScript, but it couldn't read the commit in a linked worktree.
- **[`es-git`](https://github.com/toss/es-git) 0.7.0.** Also built on libgit2, but far less used.

## Consequences

- The host depends on a native binary of about 8 MB (8.6 MB on Linux x64).
- One person writes the library. npm lists a second publisher.
- A repository in git's `reftable` format has no status.
- The library gives no name for a branch without a commit, so the host reads that one from the `HEAD` file itself.
