# 0003: Lint and format with oxlint and oxfmt

- Status: Accepted
- Date: 2026-12-21

## Context

An unhandled promise rejection ends the host and every session running in it, and the typecheck doesn't find a
promise that nobody handles. The extension that came before the host chose its linter and formatter for the same
reason
([pi-remote-control's 0011](https://github.com/tkislan/pi-remote-control/blob/main/docs/decisions/0011-lint-and-format-with-oxlint-and-oxfmt.md)).

## Decision

oxlint and oxfmt. They come from the same project, and oxlint's type-aware rules work with TypeScript 7.

- oxlint runs its `correctness` rules, plus `no-misused-promises`. `no-floating-promises` also rejects `void`,
  which hides a promise without handling its rejection.
- oxfmt uses its defaults and skips Markdown, where it would pad the tables to very long lines.
- CI runs the typecheck, the linter, and the format check on every push to `main` and every pull request. Its
  actions are locked with `gh actions-lock`.

## Alternatives

- **oxlint, and Biome's formatter.** A second tool family for the same job.
- **Biome for both.**

## Consequences

oxfmt is still at version 0.x, so an update can change the format. The exact version in `package.json` keeps that
from happening by itself.

The linter doesn't see an `async` function assigned to `ws.onmessage` and similar properties, because their type
allows any return value. It does see one passed to `addEventListener`.

`oxlint-tsgolint` has to fit both the oxlint and the TypeScript version, so update the three together.
