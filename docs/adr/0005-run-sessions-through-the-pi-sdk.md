# 0005: Run sessions through Pi's SDK in a TypeScript host

- Status: Accepted, answering `@juicesharp/rpiv-ask-user-question` through its events superseded by
  [0006](0006-answer-questions-only-through-dialogs.md)
- Date: 2026-12-21

## Context

[pi-mission-control's 0032](https://github.com/tkislan/pi-mission-control/blob/main/docs/adr/0032-run-sessions-in-a-host-program.md) leaves open how the host runs Pi. Pi offers two ways
([running Pi from a host](../kb/pi-sdk.md)): its SDK, which
runs a session as an `AgentSession` object in the host's own Node process, or `pi --mode rpc`, a child process per
session that speaks JSON over stdin and stdout.

## Decision

The host is written in TypeScript and runs each session through the SDK's `createAgentSession()`, on its main
thread, beside its connection to the app. It loads what the CLI loads, adding the CLI's built-in extensions
(codemode, tool search, MCP) itself.

Pi's questions reach the web UI through the host's own `uiContext`, passed to `session.bindExtensions()`:

- `select`, `confirm`, `input`, and `editor` go to the app as a notification, and the answer comes back as a call.
- `custom()` returns `undefined`, as in Pi's RPC mode, because there is no terminal to draw in.
- `@juicesharp/rpiv-ask-user-question` is answered through the events it offers for this, as before.

## Alternatives

- **A worker thread for each session.** One session holding the CPU would no longer stall the others or the
  connection to the app, but each worker loads its own copy of Pi, about 85 MB
  ([measured](../kb/pi-sdk.md)).
- **A host in Rust, with a `pi --mode rpc` child per session.** Each session in its own process, and the host in the
  app's language, but through a hand-written client for Pi's RPC protocol instead of Pi's own objects.

## Consequences

The protocol's TypeScript types ([pi-mission-control's 0006](https://github.com/tkislan/pi-mission-control/blob/main/docs/adr/0006-protocol-types-from-json-schema.md)) apply to the host unchanged.

Nothing replaces Pi's shared dialog functions any more, so [pi-mission-control's 0026](https://github.com/tkislan/pi-mission-control/blob/main/docs/adr/0026-answer-pis-questions-from-the-web-ui.md)'s
check of each Pi version for that goes away. Answering a permission prompt still approves a command, so an answer is
as sensitive as a prompt.

A session that holds the CPU, such as a codemode script or a slow extension handler, stalls every session and the
connection to the app until it lets go. Sessions share the host's environment, which Pi's `bash` tool passes to every
command, so the host's API key can't be kept in an environment variable.

Each new Pi version needs the built-in extensions checked against the CLI's.
