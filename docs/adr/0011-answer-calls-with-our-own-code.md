# 0011: Answer the app's calls with the host's own code

- Status: Accepted
- Date: 2026-12-25

## Context

[0004](0004-speak-json-rpc-with-vscode-jsonrpc.md) chose `vscode-jsonrpc` before the host connected to the app. The
host has since got its own connection code, which sends notifications without the library and checks what the app
sends against the app's schema with `typebox`. `vscode-jsonrpc` was never added.

Now the app makes its first calls, on the machine's files
([pi-mission-control's 0046](https://github.com/tkislan/pi-mission-control/blob/main/docs/adr/0046-reach-every-file-of-the-hosts-user.md)).
File contents travel inside the JSON-RPC messages, as base64
([pi-mission-control's 0045](https://github.com/tkislan/pi-mission-control/blob/main/docs/adr/0045-send-file-contents-as-base64-in-the-json.md)).

## Decision

The host answers calls with its own code. It never makes calls
([pi-mission-control's 0007](https://github.com/tkislan/pi-mission-control/blob/main/docs/adr/0007-json-rpc-over-the-websocket.md)),
so it doesn't need a library to match answers to them. And the schema check already covers what `vscode-jsonrpc` leaves
out: checking the parameters.

Each area of calls has an interface that the connection takes in its constructor, such as `IFilesHandler` for the
files, and one `switch` over the call's method calls the interface's function. The set of methods is closed by the app's
schema, so the type checker refuses a method that has no case.

## Alternatives

- **`vscode-jsonrpc`, as 0004 decided.** It would hand each call to its handler, write the answers, and bring
  cancellation, which JSON-RPC doesn't define, so the app would have to implement it too. The host would still need the
  schema check.
- **Handlers that services register at run time**, with `IAppConnection.handle(method, handler)`, as the first version
  did. A method that no service registered was only found when the app called it, and typing the map of handlers needed
  workarounds. Registering buys nothing while the app's schema fixes the set of methods.

## Consequences

- Cancelling a call would have to be built.
- Handing each call to its handler and writing the answers, errors included, are the host's own code.
- A new call is a change to the connection's code too: a function on a handler interface and a case in the `switch`.
