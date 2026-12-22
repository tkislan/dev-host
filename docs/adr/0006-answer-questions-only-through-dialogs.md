# 0006: Answer Pi's questions only through its dialogs

- Status: Accepted
- Date: 2026-12-22

## Context

[0005](0005-run-sessions-through-the-pi-sdk.md) answers `@juicesharp/rpiv-ask-user-question` through the events it
offers for this. [Testing it](../kb/pi-questions.md) showed that it refuses those answers when the host binds
extensions with `mode: "rpc"`, and asks through `select` and `input` instead. It takes them only with `mode: "tui"`,
which 0005 doesn't mention. There, it and other extensions draw their own dialogs with `custom()`.

## Decision

The host binds extensions with `mode: "rpc"` and answers `select`, `confirm`, `input`, and `editor`. `custom()` still
returns `undefined`. No extension gets special treatment, so the events of `rpiv-ask-user-question` aren't used.

## Alternatives

- **`mode: "tui"`, with `custom()` drawn on a virtual terminal.** Reaches the extensions that ask only that way, and
  brings the `rpiv` events back. But most extensions that use plain dialogs in `rpc` mode would draw terminal screens
  instead, which the web UI can't show as buttons and fields, and it needs terminals in the web UI first.

## Consequences

Extensions that ask only through `custom()` don't work, and one of them tells the model that the user cancelled.
Dialogs carry plain text, so descriptions end up inside the option labels.
