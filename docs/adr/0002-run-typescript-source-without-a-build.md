# 0002: Run the TypeScript source without a build

- Status: Accepted, the oldest supported Node and the version of `@types/node` superseded by
  [0012](0012-run-on-the-machines-node.md)
- Date: 2026-12-21

## Context

Node runs TypeScript files directly by removing their types, as long as the code uses only syntax that can be
erased. What is the least tooling the host needs to be written in TypeScript? The same question was settled for
the extension that came before it
([pi-remote-control's 0001](https://github.com/tkislan/pi-remote-control/blob/main/docs/decisions/0001-run-typescript-source-without-a-build.md)).

## Decision

Type-check only: Node runs `src/`, and `tsc` runs with `noEmit`. `tsconfig.json` sets `erasableSyntaxOnly`, so
nothing passes the typecheck that Node can't run.

- npm with exact versions.
- `@types/node` stays on major 22 while `.nvmrc` pins a newer Node for development. The host runs on the
  machine's Node, and Pi supports 22.19 and later, so newer types would let through APIs that some machines
  don't have.
- `@earendil-works/pi-coding-agent` is an ordinary dependency with an exact version, because the host imports it
  and runs it.
- `skipLibCheck` is on because declarations among Pi's dependencies don't pass on their own: some import JSON
  without the attribute that `nodenext` requires, others use browser types.
- The package is `private`.

## Alternatives

- **Compile to `dist/` and run the output.** The code that is checked would no longer be the code that runs.

## Consequences

`@types/node` moves to a new major only when Pi raises its minimum Node version. Enums, namespaces, and parameter
properties are not available.
