# How Pi's subagents reach the app

Observed on 2026-12-15 in Pi 1.10.0, with [a fake model](pi-with-a-fake-model.md), Pi's example
`examples/extensions/subagent` from the npm package, and an extension that wrote down what it saw. One
subagent ran alone and two in parallel, each with a shell command.

- **Pi has no subagents of its own.** An extension adds them. The example runs each one as
  `pi --mode json -p --no-session` and reads the messages it prints.
- **In a program that isn't Pi, the example starts that program again**, and so
  [it doesn't work in the host](#which-extensions-work-in-the-host). It runs `process.argv[1]` with Pi's arguments.
- **A finished subagent's transcript is stored in the parent session.** The tool result entry of the
  `subagent` call holds every user, assistant, and tool result message of each subagent, under
  `details.results[].messages`. Reading the parent's session shows them, and no other session file exists.
- **A running subagent shows up as tool output.** The parent gets a `tool_execution_update` for the
  `subagent` call when a subagent starts, finishes a message, or ends. Each update holds all messages so far of
  all subagents in that call, so it repeats everything the one before it held. Text isn't streamed piece by piece.
- **The subagent process loads the same extensions as the parent**, from the same agent directory. There, each
  extension sees a session of its own with a new ID, nothing that links it to the parent, and no session file.
- **`details` belongs to the extension that runs the subagent.** Another subagent extension can store a different
  shape, or nothing.

## The most used subagent extensions

On 2026-12-15, npm counted these downloads in the last month, among 260 packages with the `pi-package` keyword
that mention subagents. Pi itself had 35.7 million.

| Package | Downloads | GitHub stars |
|---|---|---|
| [`pi-subagents`](https://github.com/nicobailon/pi-subagents) | 777,010 | 4,360 |
| [`@tintinweb/pi-subagents`](https://github.com/tintinweb/pi-subagents) | 166,142 | 1,555 |
| `gentle-pi`, a whole setup that includes subagents | 48,431 | |
| [`@gotgenes/pi-subagents`](https://github.com/gotgenes/pi-packages) | 33,130 | 291 |

Read in the source of `pi-subagents` 0.90.0 and `@tintinweb/pi-subagents` 0.27.0, not run:

- **Both save each subagent as a Pi session file whose header names the parent's file in `parentSession`.** The
  files sit in a folder named after the parent, beside the parent's file, so Pi's `/resume` doesn't list them.
  `@tintinweb/pi-subagents` keeps subagents started by other subagents in memory only.
- **Both run subagents in the background by default, through Pi's SDK.** `@tintinweb/pi-subagents` runs them in
  the parent's process. `pi-subagents` runs them in a separate Node process, or in the parent's process when
  asked to wait.
- **Installed extensions run inside them.** Background subagents of both load the installed extensions, and see
  `ctx.mode` as `print`. `pi-subagents` doesn't load them in subagents that run in the parent's process, unless
  an extension registers itself with its `registerRequiredChildExtensions`.
- **The parent session gets a record, not the transcript.** `@tintinweb/pi-subagents` appends a custom entry of
  type `subagents:record` with the result and the session file. `pi-subagents` stores the session file in its
  tool result and, for a background run, sends a custom message of type `subagent-notify` when it ends.

## Which extensions work in the host

Tried on 2026-12-29 with Pi 1.12.0 on Node 26.15.1, in sessions of the real host with
[the fake model](pi-with-a-fake-model.md), one subagent at a time.

- **The most used ones work.** `pi-subagents` 0.91.0, waiting and in the background, and `@tintinweb/pi-subagents`
  0.27.0 and `@gotgenes/pi-subagents` 27.0.0, both waiting, ran their subagent, and the session ended. They use Pi's SDK
  for it and need no `pi` program.
- **Those that run `process.argv[1]` don't**, such as Pi's example. In the host that is `src/main.ts`, so they start a
  second host. It ignores Pi's arguments, registers with the app and never ends, and the session waits for it. The host
  leaves it so, because the most used extensions work.
- **Pi has no setting for this.** [The report](https://github.com/earendil-works/pi/issues/9872) that the example does
  this in programs that embed Pi was closed by a bot, and nobody has reopened it. Setting `process.argv[1]` to
  `dist/bundle/cli.js` of the installed SDK when the host starts made the example work, also on Node 22.19.0.
- **An extension that the host itself adds conflicts with the user's.** All three worked when the host passed their path
  in `additionalExtensionPaths`. But when the user had also installed one with a tool of the same name, Pi reported an
  error for it, and the host then starts no session.
