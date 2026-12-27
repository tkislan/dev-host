# 0016: Update dependencies with Renovate, minor and patch versions in one pull request

- Status: Accepted
- Date: 2026-12-27

## Context

The npm packages and GitHub Actions are pinned to exact versions, and nothing updated them. pi-mission-control uses
Renovate
([its 0043](https://github.com/tkislan/pi-mission-control/blob/main/docs/adr/0043-update-dependencies-with-renovate.md)).

## Decision

[Renovate](https://docs.renovatebot.com) opens the pull requests for new versions, with the settings of
pi-mission-control's `renovate.json`. It covers the npm packages, GitHub Actions with their lock file, and `.nvmrc`.

What differs here:

- All minor and patch versions come in one pull request.
- A major version of TypeScript comes together with that of `oxlint-tsgolint`, which has to fit it
  ([0003](0003-lint-and-format-with-oxlint-and-oxfmt.md)).
- Renovate leaves the major version of `@types/node` and the oldest Node that CI tests on alone. Both follow the oldest
  Node that Pi supports ([0002](0002-run-typescript-source-without-a-build.md)).

## Alternatives

- **A pull request for each version, as in pi-mission-control.** One that breaks something doesn't hold up the others,
  but there are more of them to merge.

## Consequences

Renovate starts once `renovate.json` is on `main`.

One version that fails CI holds up the whole group. An update of oxfmt can do that by changing the format: run
`npm run format` on Renovate's branch, and merge it soon, because Renovate stops updating a branch that someone else
committed to.

When Pi raises its minimum Node version, `engines`, the version in `ci.yml`, and `@types/node` are changed by hand.
