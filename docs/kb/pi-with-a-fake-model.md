# Running Pi without a real model

Tried with Pi 1.10.0 on Node 26 on 2026-12-14. No account, key, or network is needed, and everything but the
model is real: tools run, and session files are written as usual.

`src/session/fake-pi/` is a Pi directory with such a model, ready to use. pi-mission-control's tests run dev-host with
it, so they depend on its path and its answers. These variables are all that a host needs for it:

- `PI_CODING_AGENT_DIR`: the path of `src/session/fake-pi`. Pi writes a `models-store.json` into it, and several hosts can
  use it at once: 24 did on 2026-12-27.
- `PI_CODING_AGENT_SESSION_DIR`: a folder for the sessions, which would go into `fake-pi/sessions` otherwise.
- `PI_OFFLINE=1`.

Pi's AI package contains a fake provider, `fauxProvider` in `@earendil-works/pi-ai/providers/faux`. Pi's
documentation doesn't mention it. An extension can offer it as a model:

```ts
const faux = fauxProvider({ provider: "fake", models: [{ id: "fake-1" }], tokensPerSecond: 200 });
const reply = (context) => {
  faux.appendResponses([reply]);
  return fauxAssistantMessage("...");
};
faux.setResponses([reply]);
export default (pi) => pi.registerProvider(faux.provider);
```

- Each response is used once. A function that adds itself again, as above, answers forever.
- `fauxToolCall("bash", { command })` with `stopReason: "toolUse"` makes Pi run the command for real.
- Start it with `--no-extensions --no-skills --no-context-files -e <file> --provider fake --model fake-1`, plus
  `PI_OFFLINE=1` and a `PI_CODING_AGENT_DIR` of its own. Without those, Pi puts the machine's skills
  and `AGENTS.md` into the session.
- `pi -p` waits for its standard input to end, so outside a terminal it needs `</dev/null`.
- `RpcClient` from `@earendil-works/pi-coding-agent` drives it from a script.
- Through the SDK, register it from an inline extension factory of `DefaultResourceLoader`, and pass
  `model: faux.getModel()`, `SettingsManager.inMemory()`, and `SessionManager.inMemory(cwd)` to
  `createAgentSession()`. `PI_OFFLINE=1` and a `PI_CODING_AGENT_DIR` of its own still apply. Tried on 2026-12-21
  with Pi 1.10.0 on Node 26.15.1, with three sessions at once.
- In an extension that Pi loads from a file, importing `@earendil-works/pi-ai/providers/faux` fails with `Cannot find
  module '…/pi-ai-extension-view.js/providers/faux'`. Import it from `@earendil-works/pi-ai` instead, which works from
  any folder. Seen on 2026-12-26 and 2026-12-27 with Pi 1.12.0, through the SDK.
- Give the extension's provider a made-up key in `auth.json`, as `src/session/fake-pi/` does. Without one,
  Pi 1.12.0 missed the extension's model in 28 of 150 starts through the SDK on Node 26.15.0, and in 5 of 150 on
  22.19.0, and `prompt()` rejected with `No API key found for the selected model.` With the key, all 300 starts found
  it. Seen on 2026-12-26.
- Compaction refuses a short session unless `compaction.keepRecentTokens` is lowered in `settings.json`.
