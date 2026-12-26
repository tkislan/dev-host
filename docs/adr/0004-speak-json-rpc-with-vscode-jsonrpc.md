# 0004: Speak JSON-RPC through vscode-jsonrpc

- Status: Superseded by [0011](0011-answer-calls-with-our-own-code.md)
- Date: 2026-12-21

## Context

The app and the host exchange JSON-RPC 2.0 messages over the WebSocket. Only the app makes calls, and the host
answers them and sends notifications. Each side picks its own library
([pi-mission-control's 0007](https://github.com/tkislan/pi-mission-control/blob/main/docs/adr/0007-json-rpc-over-the-websocket.md)).
The extension that came before the host compared the TypeScript libraries
([pi-remote-control's 0003](https://github.com/tkislan/pi-remote-control/blob/main/docs/decisions/0003-speak-json-rpc-with-vscode-jsonrpc.md)).

## Decision

[vscode-jsonrpc](https://github.com/microsoft/vscode-languageserver-node/tree/main/jsonrpc). Requests can be
cancelled, and it has no dependencies. It is also the most used of these packages and is maintained by Microsoft.

## Alternatives

- **[json-rpc-2.0](https://github.com/shogowada/json-rpc-2.0).** Needs less code to connect and has request
  timeouts, but no cancellation, and depends on one maintainer.
- **rpc-websockets, jayson, or @metamask/json-rpc-engine.** Five or more dependencies each, and rpc-websockets is
  under the LGPL.

## Consequences

Seen when testing version 10.0.2:

- Import from `vscode-jsonrpc/node`. With the bare package name, messages fail with "No runtime abstraction layer
  installed".
- Requests still waiting when the connection closes never settle until `dispose()` is called.
- Requests have no timeout of their own.
- Parameters are not checked at runtime, whatever their TypeScript type says.
- The message of an error thrown in a request handler is sent to the other side.
- It drops batch requests without a reply, so the protocol can't use them.
- Cancelling sends a `$/cancelRequest` notification with the request's `id`, as in the Language Server Protocol.
  JSON-RPC itself doesn't define this, so the app has to implement it.
