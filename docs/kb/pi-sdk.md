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
- **Without a terminal, someone else must decide project trust.** Print, JSON, and RPC modes can't show Pi's prompt,
  and the default setting, `ask`, then skips a folder's extensions, skills, settings, and MCP servers without telling
  anyone. Context files such as `AGENTS.md` load either way (`docs/security.md`). An SDK host can decide through
  `resolveProjectTrust`, passed to `DefaultResourceLoader.reload()` (`dist/core/resource-loader.d.ts`).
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
