# Pi behavior

What testing showed and Pi's documentation doesn't say. Found by the extension that came before the host,
[pi-remote-control](https://github.com/tkislan/pi-remote-control/blob/main/docs/pi-behavior.md), with Pi 1.10.0 in
a terminal, as the npm package on Node 26 and as the standalone Bun binary, and in RPC mode with the npm package.
It was seen through Pi's extension API: check a fact through the SDK before relying on it, and again when the
pinned Pi version changes.

## Subagents

- Nothing marks a session as a subagent. `PI_CODING_AGENT=true` doesn't help: Pi sets it in its own process
  too.
- Some subagents are separate processes. Pi's own example starts `pi --mode json -p --no-session`, which
  inherits the environment. A variable deleted from `process.env` is missing from the agent's bash commands and
  from child processes started with the default environment.
- Others run inside the same process, through the SDK. They share `process.env` and `globalThis` with the
  main session, and run in `print` mode with `ctx.hasUI` false unless their host sets something else.

## Stopping a run

Seen through the extension API's `ctx.abort()`. For the SDK's `session.abort()`, see
[Running Pi from a host](pi-sdk.md).

- It ended the running shell command, and `agent_settled` followed with `aborted: true`.
- A prompt that was queued when it ran is not cancelled. In a terminal, Pi moves it into the local input field,
  unsent. In RPC mode, Pi runs it after the stop.
- It doesn't close an open dialog. The session stays busy until somebody answers it. Calling `ctx.abort()` and
  then closing the dialog without an answer ended the run, and the command that Pi's `permission-gate.ts` was
  asking about didn't run.

## Messages and entries

- Pi emits `message_end` before it stores the message. The entry and its ID exist only after the handlers
  have returned; a `setTimeout` of 0 was enough. `turn_end` comes later and has the IDs: `messageEntryId` for
  the model's message, `toolResultEntryIds` for the tool results.
- `ctx.sessionManager.getEntries()` returns entries in the order they were added, so everything after a known
  ID is what came later.
- Extensions get no event for a new entry as such. Labels and entries from other extensions appear without
  one, so look for new entries whenever any event arrives. The SDK's events include `entry_appended`, but only
  for a custom entry that an extension adds with `pi.appendEntry()` (Pi's `docs/json.md`).
- Going back in the session tree without a summary adds no entry. Only `session_tree` and
  `ctx.sessionManager.getLeafId()` show the new position.
- Two Pi processes can have the same session open. Both then report the same session ID, but each has entries
  that the other doesn't.
