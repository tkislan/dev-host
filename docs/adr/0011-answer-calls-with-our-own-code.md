# 0011: Answer the app's calls with the host's own code

- Status: Accepted
- Date: 2026-12-25

## Context

[0004](0004-speak-json-rpc-with-vscode-jsonrpc.md) chose `vscode-jsonrpc` before the host connected to the app. The
host has since got its own connection code, which sends notifications without the library and checks what the app
sends against the app's schema with `typebox`. `vscode-jsonrpc` was never added.

Now the app makes its first calls, on the machine's files
([pi-mission-control's 0046](https://github.com/tkislan/pi-mission-control/blob/main/docs/adr/0046-reach-every-file-of-the-hosts-user.md)).
File contents travel beside the JSON-RPC messages, in binary frames
([pi-mission-control's 0045](https://github.com/tkislan/pi-mission-control/blob/main/docs/adr/0045-send-file-contents-in-binary-frames.md)).

## Decision

The host answers calls with its own code. It never makes calls
([pi-mission-control's 0007](https://github.com/tkislan/pi-mission-control/blob/main/docs/adr/0007-json-rpc-over-the-websocket.md)),
so it doesn't need a library to match answers to them. And the schema check already covers what `vscode-jsonrpc` leaves
out: checking the parameters.

## Alternatives

- **`vscode-jsonrpc`, as 0004 decided.** It would hand each call to its handler, write the answers, and bring
  cancellation, which JSON-RPC doesn't define, so the app would have to implement it too. The host would still need the
  schema check, and its own code for the binary frames and their confirmations.

## Consequences

- Cancelling a call would have to be built. Without it, the app can't tell the host that it has given up on a call, so
  the host drops content that hasn't moved for 60 seconds, the app's own limit.
- Handing each call to its handler and writing the answers, errors included, are the host's own code.
