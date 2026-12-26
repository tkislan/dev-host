# 0012: Ship no standalone executable for now

- Status: Accepted
- Date: 2026-12-26

## Context

The host runs from source ([0002](0002-run-typescript-source-without-a-build.md)), so every machine needs Node, a
checkout and `npm ci`. A standalone executable would need none of them, and was tried with Pi's SDK packed in. Pi's
extensions expect a `node` program beside Pi, and a single executable has none
([what was tried](../kb/standalone-executable.md)).

## Decision

Node has to be installed on the machine. There is no executable and no other package for now.

## Alternatives

- **A single executable.** In one made by Node, the most used subagent extension refuses to run subagents in the
  background, which is its default. One made by Bun started a second host instead.
- **An archive with its own `node`.** Everything that was tried worked from it. It can come later, and needs a build and
  a way to replace it on the machine.

## Consequences

- Installing the host stays a manual job on every machine.
- The oldest supported Node stays the one that Pi supports. Node's own way to build an executable needs 26.9 or later,
  which would be a reason to raise it.
