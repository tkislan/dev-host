# dev-host

The program that runs on each machine for
[Pi Mission Control](https://github.com/tkislan/pi-mission-control), in TypeScript. It connects out to the app
over a WebSocket, authenticates with a user's API key, and starts, runs, and stops
[Pi](https://pi.dev) sessions headless through Pi's SDK when the app asks. Session history, live output, and
Pi's questions go to the app; prompts, steering messages, aborts, and answers come back.

pi-mission-control's `docs/` records what the app and the host must agree on: the protocol, how sessions catch
up after a reconnect, and how streamed answers and subagents reach the app
([its index](https://github.com/tkislan/pi-mission-control/blob/main/docs/README.md)). A change to the messages
between them affects both repositories. This repository records how the host works inside.

`docs/README.md` lists what is decided and what is still open. Don't settle an open question
as a side effect of another task: propose an answer, get the user's agreement, then record
it.

## Knowledge base

`docs/` is this project's memory. Your session ends and the next agent starts with nothing
but this repository, so anything worth knowing that isn't in the code goes there.

**Before you start a task**, read `docs/README.md` and open the entries that touch it.

**As part of the same change**, record what the task produced:

| What you have | Where it goes |
|---|---|
| A decision between real alternatives that would be costly to reverse: architecture, protocol, dependency, data format, security | A new `docs/adr/NNNN-short-title.md`, in the format of `docs/adr/0001-project-knowledge-in-docs.md`. One the app must agree with goes in pi-mission-control instead |
| A fact the code can't show: how Pi behaves, a library quirk, the root cause of a surprising bug, an approach that failed and why | `docs/kb/<topic>.md`, one topic per file |
| An open question raised or answered | The list in `docs/README.md` |

- Decisions the user makes in conversation count. Write them down; the chat is not kept.
- Add a line to `docs/README.md` for every new file. An entry missing from the index won't
  be found.
- Update an existing note before creating a new one.
- Never rewrite an ADR that has reached `main`. Write a new one and set the old one's status
  to `Superseded by NNNN`.
- Correct `docs/kb/` notes in place, and delete them when they stop being true. Say how you
  know each fact: a link, a test, or the Pi version you observed it on.
- When code and docs disagree, find out which is wrong and fix it in the same change.
- Leave out guesses, task progress, plans, and anything the code or git history already
  shows.

**Before you call a task done**, check whether it made a decision or taught you something
the next agent would need. If it did, it isn't done until that is written down.

## Commands

```sh
npm ci
npm start          # needs the variables in README.md
npm run typecheck
npm run lint
npm run format     # writes; npm run format:check only checks
npm test
npm run protocol   # rewrites src/protocol/, after a schema in protocol/ changed
```

There is no build step ([0002](docs/adr/0002-run-typescript-source-without-a-build.md)). CI runs the typecheck,
the linter, the format check, and the tests, so run them before you finish. It runs the tests on the Node version
in `.nvmrc` and on 22.19.0, the oldest supported one. After changing a `uses:` line in `.github/workflows/`, run
[`gh actions-lock`](https://github.com/github/gh-actions-lock), or CI fails.

`npm start` runs Node with `exec`, because the shell that npm starts doesn't pass SIGTERM on to it.

Each of the three schema files in `protocol/` is a copy of the file with the same name in
[pi-mission-control's `crates/protocol/`](https://github.com/tkislan/pi-mission-control/tree/main/crates/protocol).
Change it there first, copy it from a merged commit, and name that commit in the commit message. The types in
`src/protocol/` are generated from the copies, and CI fails when they don't match.

The tests of `src/<path>/<name>.ts` are in `<name>.test.ts` beside it, also when they use files, sockets, or child
processes: each test makes its own temporary folder and takes a free port, so nothing is shared between them. Files that
only tests use, such as `src/connection/fake-app.ts`, are beside them too. A top-level `tests/` is only for end-to-end
tests that can't be isolated like that; there are none yet.

Tests that need Pi run it with [its fake model](docs/kb/pi-with-a-fake-model.md), so they need no account, key, or
network.

## Writing the host

Read Pi's SDK in `node_modules/@earendil-works/pi-coding-agent/docs/sdk.md`, with working examples in
`examples/sdk/` of the same package. They match the installed version; <https://pi.dev/docs/latest/sdk> may be
ahead of it.

- Every session runs on the main thread, beside the connection to the app
  ([0005](docs/adr/0005-run-sessions-through-the-pi-sdk.md)). Never block it: CPU work in one place stalls every
  session and the connection.
- Handle the failures to expect, such as a lost connection or an unreadable repository, where they happen. That includes
  every socket's `error` event: an unhandled one ends the host, and every session in it.
- Exit early on any other failure, and when a service fails to start or end: the host ends with exit code 1. Don't catch
  such an error or rejection only to log it and go on. A host that is down is better than one that runs on half broken.
- Add WebSocket handlers with `addEventListener`, not `ws.onmessage =`: the linter finds an unhandled promise
  only in the first form.
- Keep the API key out of `process.env`. Sessions share the host's environment, and Pi's `bash` tool passes it to
  every command.
- Read the host's environment variables only in `src/config/`, and inject `IConfig` where a setting is needed
  ([0017](docs/adr/0017-read-the-environment-in-one-config-service.md)). Add a new setting to the object in
  `readConfig`, with a function from `parse-env.ts`, to `fakeConfig`, and to `README.md`. One that only
  tests change, such as `promptWaitLimitMs`, has a fixed value in `readConfig` instead of a variable.
- A prompt sent while a session is running needs `steer` or `followUp`; `prompt()` rejects one without that
  choice. Wait for `agent_settled`, not `agent_end`, to know that Pi won't continue on its own.

To add a service ([0009](docs/adr/0009-inject-dependencies-with-inversify.md),
[how Inversify behaves](docs/kb/inversify.md)):

- Each feature has a folder under `src/` with its own `service-registry.ts`. Load it in `src/container.ts`, and bind the
  host's services under `IHostService`.
- What belongs to one session goes into a module in `sessionModules`, in `src/session/service-registry.ts`, under a
  symbol of its own. `PiSession` takes it in its constructor, and starts and ends it
  ([0015](docs/adr/0015-a-session-starts-and-ends-itself.md)).
- To reach the app, inject `IAppConnection`. Start the work in `activate()` without waiting for the app, and send the
  current state on each `registered` event: it comes again after every reconnect, and `send()` drops what is sent while
  the host isn't registered.
- To answer a new call, add a function to the interface that `AppConnection` takes for its area, such as
  `IFilesHandler`, and a case to the `switch` in `src/connection/calls.ts`. A new area gets its own interface, which
  `AppConnection` takes in its constructor. The function gets the call's `params`, already checked against the schema,
  and returns the call's `result`. It throws a `FailedOperation` with a reason for a failure to report: any other error
  ends the host.
- Everything that is injected has an interface and a symbol of the same name.
- Services are plain classes that take their dependencies in the constructor. Apart from tests and their helpers, only
  the registries, `src/container.ts`, `src/common/start-services.ts` and the factories that create a child container may
  import `inversify`.
- A constructor has no side effects. A host service starts its work in `activate()`, and ends everything it started in
  `dispose()`.
- Set `defaultScope: "Singleton"` on every container. A child container doesn't inherit it.
- Log only through the injected `ILogger`.
- In a test, pass fakes to the constructor, or bind them in a container that loads the module under test. Don't patch
  another service's class.

## Constraints

- **Ask before adding a dependency**, and record the choice as an ADR. One that is already
  decided, such as Pi's SDK, is added with the first code that uses it.
- **Anyone who can send the host a prompt has a shell on its machine**, with the permissions of the user the host
  runs as. Every path that accepts remote input is authenticated from its first version, including in
  development.
- **Connect over `wss://` and never turn off certificate checks**: the certificate is the only proof that the
  other side is the real app. Plain `ws://` is for an app on the same machine. Never take the app's URL or the API
  key from a project folder.
- **Validate every inbound message**, and keep credentials out of logs, error messages, and sessions. Outbound
  session data holds prompts, file contents, and command output: treat all of it as sensitive.
- **This repository is public.** Keep credentials, private hostnames, and real session
  transcripts out of code, fixtures, and `docs/`.
- **Pi's SDK changes between releases.** Check the docs for the version in use instead of relying on memory. The
  npm package is `@earendil-works/pi-coding-agent`; older material uses its former name,
  `@mariozechner/pi-coding-agent`.

## Cases to leave alone

Don't write code or tests for an app and a host of different versions, such as an app that doesn't know a message
yet, and don't report it in a review of code or a plan. This holds until the first release.
