# Running Pi without a real model

Tried with Pi 1.10.0 on Node 26 on 2026-12-14. No account, key, or network is needed, and everything but the
model is real: tools run, and session files are written as usual.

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
- Compaction refuses a short session unless `compaction.keepRecentTokens` is lowered in `settings.json`.
