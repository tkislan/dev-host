# Running Pi from a host

What a program that starts Pi itself gets, compared with
[an extension](https://github.com/tkislan/pi-mission-control/blob/main/docs/kb/pi-extension-reach.md) that runs inside
a Pi someone started.

Read in the documentation and type declarations of `@earendil-works/pi-coding-agent` 1.10.0 on 2026-12-21, not run.

- **Two ways, both with more control than an extension.** The SDK's `createAgentSession()` runs a session inside a
  Node or Bun process (`docs/sdk.md`). `pi --mode rpc` runs one in a child process that takes JSON commands on stdin
  and writes responses and events to stdout (`docs/cli-integration.md`, `docs/rpc.md`); `RpcClient` drives it from
  Node. Both offer what an extension can't: `bash`, clearing the queue, turning auto-compaction and auto-retry off,
  and the queue, retry, and compaction events (`docs/rpc-commands.md`, `dist/core/agent-session.d.ts`).
- **Both answer extensions' dialogs without replacing `ctx.ui`.** In RPC mode, `select`, `confirm`, `input`, and
  `editor` become an `extension_ui_request` that waits for an `extension_ui_response` with the same ID, and `custom()`
  returns `undefined` (`docs/rpc-extension-ui.md`). An SDK host passes its own `uiContext` to
  `session.bindExtensions()`.
- **SDK sessions miss three of the CLI's built-in extensions.** codemode, tool search, and MCP load only when the host
  adds them to `DefaultResourceLoader` (`docs/sdk.md`). RPC mode loads what the CLI loads.
- **Extensions load in RPC mode**, with `ctx.mode` set to `rpc`.
- **An SDK host does in code what an extension couldn't.** `session.executeBash()` adds the command and its output to
  the session, as a typed `!` command does. `compact()`, `setModel()`, `steer()`, `followUp()`, and `clearQueue()` are
  methods of the session, and `AgentSessionRuntime` starts, switches, and forks sessions
  (`dist/core/agent-session.d.ts`, `docs/sdk.md`). The `uiContext` it passes has 33 methods, most of them for the
  terminal (`ExtensionUIContext` in `dist/core/extensions/types.d.ts`).
- **Without a terminal, someone else must decide project trust.** The CLI's print, JSON, and RPC modes can't show Pi's
  prompt, and the default setting, `ask`, then skips a folder's extensions, skills, settings, and MCP servers without
  telling anyone. Context files such as `AGENTS.md` load either way (`docs/security.md`). The SDK doesn't ask and
  doesn't skip: it trusts every folder, as seen below. An SDK host can decide through `resolveProjectTrust`, passed to
  `DefaultResourceLoader.reload()` (`dist/core/resource-loader.d.ts`), or through `SettingsManager.create()`.
- **Without a terminal, someone else must sign in to providers.** `/login` belongs to Pi's terminal UI and saves the
  credential in `auth.json` (`docs/subscriptions.md`). `ModelRuntime.login()` runs the same sign-in for an SDK host,
  asking and telling through an `AuthInteraction` with only `prompt()` and `notify()` (`dist/core/model-runtime.d.ts`,
  `@earendil-works/pi-ai`'s `dist/auth/types.d.ts`). It saves the credential through the runtime's credential store,
  `auth.json` by default. Some sign-ins end on their own, Google's after 7 days.
- **Every account sign-in can be finished on another device.** Read in `@earendil-works/pi-ai` 1.10.0's
  `dist/auth/oauth/`. GitHub Copilot, Kimi, Meta, and xAI, and Codex as an option, show a code to enter on the
  provider's site (`device_code` events). Anthropic, Google AI Ultra, OpenAI, Codex, and OpenRouter wait for the
  browser at `127.0.0.1` on the machine that started the sign-in, and also accept the final URL from the browser's
  address bar, or the code, pasted into a `manual_code` prompt. Those flows use PKCE, so the pasted code is useless
  without the verifier that stays on that machine.
- **The provider decides where the browser goes after sign-in, not the app.** Each flow sends it to an address
  registered for Pi's client: a free port on `127.0.0.1` for Google's "Desktop app" client, which accepts nothing
  else; `http://127.0.0.1:1455/auth/callback` for OpenAI; `http://localhost:53692/callback` for Anthropic, which can
  also send it to a page on `platform.claude.com` that shows a code to copy. Kimi and Meta put the code in the link
  they give, so their sign-in takes one tap. The others need the final URL or the code pasted.
- **A Google AI Ultra credential works only on the machine that signed in.** Google binds its refresh token to a key
  pair that the sign-in creates there, and every renewal is signed with that key (`google-ai-ultra.js`).

Tried on 2026-12-21 with Pi 1.10.0 on Node 26.15.1, through the SDK, with [the fake model](pi-with-a-fake-model.md):

- **SDK sessions run in worker threads.** Three sessions, each in its own worker, ran a `bash` call at the same time,
  each in its own working directory. Pi 1.10.0 never calls `process.chdir()`, which fails in a worker, and has no
  native addons; its image and QuickJS libraries are WebAssembly. Third-party extensions weren't tried.
- **A worker keeps one session's CPU work from stalling the others.** An extension handler that held the CPU for 2
  seconds delayed only its own session: the other two finished in 0.66 seconds, and the main thread's timers ran at
  most 3 ms late. With all three sessions on one thread, all of them finished after 2.17 seconds, and the main
  thread stood still for 2 seconds.
- **Each worker loads its own copy of Pi.** The process used 148 MB with one session worker, 473 MB with five, and
  864 MB with ten. Ten sessions on one thread used 179 MB.
- **A worker gets a copy of `process.env`** made when it starts, unless the host passes it an `env` of its own.

Tried on 2026-12-26 with Pi 1.12.0 on Node 22.19.0 and 26.15.0, through the SDK, with
[the fake model](pi-with-a-fake-model.md):

- **`prompt()` finishes when the whole run has ended.** Its option `preflightResult` is called earlier: with `started`
  once Pi has accepted the prompt, and with `handled` when an extension's `input` handler consumed it and no run starts.
  Without a usable model or key, `prompt()` rejects and never calls it, and Pi stores nothing.
- **Before `started`, `abort()` can have no lasting effect.** A prompt whose session was aborted earlier still ran its
  command, unless extensions' `before_agent_start` handlers were running at that moment. Afterwards, `abort()` ends the
  run and its shell command: the tool's result is `Command aborted`, and the last answer has the `errorMessage`
  `This operation was aborted`.
- **The session file doesn't exist yet at `started`.** Pi creates it when it stores the prompt, a few milliseconds
  later, or later still when an extension's `agent_start` handler takes long. Until then only the session's own
  `SessionManager` has the session, and `SessionManager.list()` leaves it out.
- **`SessionManager.create(folder)` has the session's ID at once**, and makes no folder or file. A runtime created with
  it keeps that ID.
- **When Pi can't write the session file, `prompt()` rejects after `started`.** The host doesn't catch that, so it ends
  with exit code 1.
- **`SettingsManager.create()` trusts every folder** unless it gets `projectTrusted: false`. A trusted folder's
  `.pi/extensions` run inside the host's process. Untrusted, a folder's `.pi/settings.json`, `.pi/SYSTEM.md`,
  extensions, prompt templates and skills, also those in `.agents/skills`, didn't load, and its `AGENTS.md` did. The
  setting `defaultProjectTrust: "always"` made no difference to `projectTrusted: false`.
- **`createAgentSession()` alone doesn't know the models that extensions register.** It found no model where
  `createAgentSessionServices()` followed by `createAgentSessionFromServices()` found the fake one.
- **`AgentSessionRuntime.dispose()` does more than `AgentSession.dispose()`.** It first waits for `abort()` and for the
  extensions' `session_shutdown` handlers, and last for credentials that are being saved. Both stop the paid requests
  that keep a prompt cache warm. The waiting for credentials and the cache were read in `dist/core/`, not tried. Call it
  once: after a second call, a `session_shutdown` handler had run twice.
- **`SessionManager.create(folder)` and `SessionManager.list(folder)` use the same store as the CLI**, so a session that
  `pi -p` ran in the folder is listed. With Pi's `sessionDir` setting the CLI stores its sessions elsewhere, and they
  aren't. The SDK also leaves out `PI_CODING_AGENT_SESSION_DIR`, which only the CLI reads, so the host passes it on.
- **Two folders can share a store.** Pi names a folder's store after its path with `/` turned into `-`, so the sessions
  of `code/a-b` are also listed and read for `code/a/b`. The CLI does the same: `pi -c` in one continued the session of
  the other.
- **An extension that can't be loaded doesn't stop the SDK.** The CLI exits with code 1. The SDK only records the
  failure in `resourceLoader.getExtensions().errors`, and the session would run without the extension, so the host
  checks that list itself. A provider or virtual model that Pi refuses to register is recorded elsewhere, as an `error`
  in the services' `diagnostics`, and the session could run with another model. The host checks for those too. An
  invalid `models.json` is only a `warning` there, and the CLI goes on as well.
- **An extension's code is loaded once for each process.** After an edit, the next session still ran the old version.
- **Pi's `httpProxy` setting had no effect.** The CLI's request to the model went to the proxy, and the host's didn't.
- **`bindExtensions({})` binds with `mode: "print"`**, and without a `uiContext`, `ctx.hasUI` is `false`.
- **Pi can store half of a surrogate pair**, in a prompt, in an answer's text, thinking, tool arguments and
  `errorMessage`, and in the result of an extension's tool: it stores what it gets. `JSON.stringify` writes the half as
  an escape such as `\ud83d`, which the app's parser refuses, so the host replaces it in every text it sends. Where the
  built-in `bash`, `read` and `grep` cut a long line of emoji, no emoji was cut in two.

Tried on 2026-12-30 with Pi 1.12.0 on Node 26.15.1, through the SDK, with [the fake model](pi-with-a-fake-model.md),
unless a point says that it was read in `dist/core/`:

- **`prompt()` queues or starts a run, depending on whether one is active.** With `streamingBehavior: "followUp"`, a
  prompt sent during a run waits until the agent has finished, and `preflightResult` is called with `queued`. The
  `prompt()` call of a queued prompt finishes at once. Without `streamingBehavior`, it rejects during a run.
- **Waiting prompts run inside the active run**, one after the other. The `prompt()` call that started the run finishes
  after the last of them.
- **`getFollowUpMessages()` has the texts that wait**, only in memory. Pi stores a prompt when its turn comes.
- **After `abort()`, waiting prompts don't run, but stay in the queue.** They ran after the next prompt of the same
  session object. The host disposes the runtime after `abort()`, so there they never run.
- **`isStreaming` is `false` once the run is ending**, which is before the extensions' `agent_settled` handlers run.
  While they ran, `prompt()` returned at once without calling `preflightResult`, and Pi ran the prompt after them. So
  the host looks at `isStreaming` before it gives Pi a prompt.
- **An extension can start a run before the host's first prompt**, with `pi.sendUserMessage()` in its `session_start`
  handler. The first prompt is then queued as well, and its `prompt()` call finishes long before its answer.
  `waitForIdle()` finishes after the run. If that run fails, Pi reports the error to its extensions and not to the host.
- **`steer()` and `followUp()` expand prompt templates**, and `prompt()` with `expandPromptTemplates: false` doesn't.
  They also expand skill commands, and throw for the command of an extension (read).
- **`SessionManager.open(path, sessionDirectory, folder)` continues a stored session** under the same ID, in the same
  file, and with its model, also when that isn't the default one. Without `folder`, the manager keeps the folder that
  the file names, and `createAgentSessionRuntime()` refuses the session when that folder is gone (read).
- **Pi writes to a continued session's file only after `started`.** When it can't, `prompt()` rejects, which ends the
  host. So the host checks first that it can write to the file. A file in an older format or without a final newline is
  an exception: `SessionManager.open()` already writes to it, and throws when it can't, which ends the host too.
