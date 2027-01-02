# Knowledge base

Index of what is known and decided about the host. `AGENTS.md` says when and how to add to it. What the app and
the host must agree on is in
[pi-mission-control's index](https://github.com/tkislan/pi-mission-control/blob/main/docs/README.md), above all
[0032](https://github.com/tkislan/pi-mission-control/blob/main/docs/adr/0032-run-sessions-in-a-host-program.md),
which made the host.

## Decisions

- [0001: Keep project knowledge in `docs/`](adr/0001-project-knowledge-in-docs.md)
- [0002: Run the TypeScript source without a build](adr/0002-run-typescript-source-without-a-build.md)
- [0003: Lint and format with oxlint and oxfmt](adr/0003-lint-and-format-with-oxlint-and-oxfmt.md)
- [0004: Speak JSON-RPC through vscode-jsonrpc](adr/0004-speak-json-rpc-with-vscode-jsonrpc.md), superseded by 0011
- [0005: Run sessions through Pi's SDK in a TypeScript host](adr/0005-run-sessions-through-the-pi-sdk.md), partly superseded by 0006
- [0006: Answer Pi's questions only through its dialogs](adr/0006-answer-questions-only-through-dialogs.md)
- [0007: Read the API key from a file](adr/0007-read-the-api-key-from-a-file.md)
- [0008: Read git through `@napi-rs/simple-git`](adr/0008-read-git-through-simple-git.md), extended by 0014
- [0009: Inject dependencies with Inversify](adr/0009-inject-dependencies-with-inversify.md), partly superseded by 0015
- [0010: Log JSON lines with the host's own logger](adr/0010-log-json-lines-with-our-own-logger.md)
- [0011: Answer the app's calls with the host's own code](adr/0011-answer-calls-with-our-own-code.md)
- [0012: Ship no standalone executable for now](adr/0012-ship-no-standalone-executable-for-now.md)
- [0013: Load a folder's `.pi` resources only when it is trusted](adr/0013-load-a-folders-pi-resources-only-when-trusted.md)
- [0014: Change checkouts through the git command](adr/0014-change-checkouts-through-the-git-command.md)
- [0015: A session is one object that starts and ends itself](adr/0015-a-session-starts-and-ends-itself.md), extended by
  0018
- [0016: Update dependencies with Renovate, minor and patch versions in one pull request](adr/0016-update-dependencies-with-renovate.md)
- [0017: Read the environment in one config service, with TypeBox](adr/0017-read-the-environment-in-one-config-service.md)
- [0018: Queue further prompts in Pi, and open a session again for each run](adr/0018-queue-prompts-in-pi.md)
- [0019: Read GitHub through the user's `gh`](adr/0019-read-github-through-gh.md), extended by
  [pi-mission-control's 0057](https://github.com/tkislan/pi-mission-control/blob/main/docs/adr/0057-read-a-branchs-pull-request.md)
- [0020: Run terminals with node-pty and a screen on the host](adr/0020-run-terminals-with-node-pty.md)
- [0021: Lay the app's profile over Pi's settings, without changing the machine's file](adr/0021-lay-the-apps-profile-over-pis-settings.md)

## Knowledge

- [Running Pi from a host](kb/pi-sdk.md): the SDK and RPC mode, starting, ending and storing a session, queued
  prompts, project trust, provider sign-in, worker threads
- [Pi's settings and its other configuration files](kb/pi-settings.md): what Pi offers to read and change them, which
  settings have an effect in the host, and which reach a running session
- [How Pi's extensions ask questions](kb/pi-questions.md): which ones a host can answer
- [Running terminals in the host](kb/terminals.md): how a shell ends, output that gets lost, what a saved screen leaves
  out, and what blocks or ends the host
- [Reading and watching a git checkout](kb/git-status.md): git's files, and the library's calls
- [Changing a checkout with the `git` command](kb/git-command.md): reading its status, what a stash, switch or pull does
  without an error, and stopping git and its hooks
- [Reading pull requests with `gh`](kb/github-cli.md): which one it finds, what it prints, its exit codes, and the
  environment variables that change them
- [Node's WebSocket client](kb/node-websocket.md): refused handshakes, closing, binary messages, pings, large answers
  and the send queue, message sizes, and what differs between Node versions
- [Node's file functions](kb/files.md): creating and deleting, paths with links, `..` or NUL bytes, overlapping writes,
  `/proc`, how long a SHA-256 takes, base64, and FIFOs
- [Inversify](kb/inversify.md): what the typecheck misses, and child containers
- [TypeBox](kb/typebox.md): decoding `process.env` empties it, converting accepts too much, and what its errors hold
- [Writing the log to stdout](kb/stdout.md): readers that go away or hang, and exiting
- [Node's test runner](kb/node-test.md): when a file's hooks run, and a loop that `timeout` can't end
- [Packing the host with its own Node](kb/standalone-executable.md): what was tried, and what broke with Pi's extensions
- [How Pi's subagents reach the app](kb/pi-subagents.md), and which subagent extensions work in the host
- [Running Pi without a real model](kb/pi-with-a-fake-model.md)
- [Pi behavior](kb/pi-behavior.md): subagents, stopping a run, and entries, as found through the extension API

## Open questions

- How is the host installed once Node, a checkout and `npm ci` on every machine are too much to ask? An archive with its
  own `node` worked, a single executable didn't ([what was tried](kb/standalone-executable.md)).
- Which folders may the app start sessions in? Its file operations reach every path that the host's user can
  ([pi-mission-control's 0046](https://github.com/tkislan/pi-mission-control/blob/main/docs/adr/0046-reach-every-file-of-the-hosts-user.md)).
- Once a session outlives its run, should it keep Pi's default cache warming (`idle`), which can make paid requests for
  up to 30 minutes after each run, or warm only during runs (`streaming`)? For now, the host ends a session with its
  run, and the warming with it.
- How does the host sign in to model providers when the web UI asks ([what Pi offers](kb/pi-sdk.md))?
- Which calls carry the app's profile of Pi's settings, and the changes to one machine's settings, to the host
  ([0021](adr/0021-lay-the-apps-profile-over-pis-settings.md))? The host's part exists, and nothing calls it yet.
- Should the host add a question tool of its own, so that the web UI can show several questions, descriptions, and
  multi-select as one form? [Pi's dialogs can't](kb/pi-questions.md).
