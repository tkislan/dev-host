# 0012: Run on the machine's Node, 26.9 or later

- Status: Accepted
- Date: 2026-12-26

## Context

[0002](0002-run-typescript-source-without-a-build.md) let the host run on Node 22.19 and later, because Pi does. So CI
ran the tests on two versions, and `@types/node` stayed on major 22. The host is a fresh project and far from mature, so
older versions aren't worth supporting now.

A standalone executable was tried too, so that a machine needs no Node. Pi's extensions expect a `node` program beside
Pi, and a single executable has none ([what was tried](../kb/standalone-executable.md)).

## Decision

Node 26.9 or later has to be installed on the machine, and the host runs from source. There is no executable and no
other package for now. `engines` in `package.json` names the version, and `engine-strict` in `.npmrc` makes `npm ci`
fail on an older one, where npm would only warn. 26.9 is the first version that can embed the host's files in an
executable, so that way stays open.

`@types/node` follows the major version that the host requires. CI runs the tests only on the version in `.nvmrc`.

## Alternatives

- **Keep 22.19 as the oldest version.** A second version to test and to write for, in a project this young.
- **A single executable.** In one made by Node, the most used subagent extension refuses to run subagents in the
  background, which is its default. One made by Bun started a second host instead.
- **An archive with its own `node`.** Everything that was tried worked from it. It can come later, and needs a build and
  a way to replace it on the machine.

## Consequences

- Every machine needs Node, a checkout and `npm ci`. One that has an older Node for Pi itself needs a newer one.
- An API that is newer than 26.9 passes the typecheck and CI, and fails on 26.9.
