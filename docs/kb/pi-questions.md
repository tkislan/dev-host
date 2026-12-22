# How Pi's extensions ask questions

Pi has no question tool and no permission prompts of its own; extensions add both. They ask through `ctx.ui`, which an
SDK host supplies as the `uiContext` of `session.bindExtensions()`.

## Question extensions

Tried on 2026-12-22 with Pi 1.11.0 on Node 26.15.1, through the SDK, with
[the fake model](pi-with-a-fake-model.md). The test host set `mode: "rpc"`, picked the first option, and returned
`undefined` from `custom()`. Each extension asked one question with two options.

| Extension | What happened |
|---|---|
| `@juicesharp/rpiv-ask-user-question` 2.16.0 | Answered through `select` |
| `pi-ask-user` 0.17.2 | Answered: called `custom()` first, then `select` |
| `@gagansd/pi-ask` 0.2.0 | Answered through `select`, with a second `select` to submit |
| `@adeildo/pi-ask-questions` 7.3.2 | Answered through `select` |
| `@fitchmultz/pi-ask-question` 0.6.25 | Answered through `select` |
| `@xynogen/pix-ask` 0.4.5 | Called only `custom()`, and told the model "User cancelled the questionnaire" |
| `pi-ask-question-lite` 0.2.3 | Refused: "ask needs the interactive TUI" |
| `@mrclrchtr/supi-ask-user` 22.0.0 | Didn't register its tool, which it does only in `tui` mode |
| `@zhushanwen/pi-ask-user` 7.5.4 | Sent a form as JSON through `select`, meant for its own host, and failed on a plain answer |

- **`rpiv-ask-user-question` takes answers through its events only in `tui` mode.** In `rpc` mode it still announces
  the question as `rpiv:ask-user:prompt`, with descriptions and `multiSelect`, but rejects `rpiv:ask-user:answer` with
  the code `unsupported_host`.
- **Its dialogs lose what a form would show** (its `docs/hosts.md`, not tried). It asks one question at a time.
  Multi-select becomes a text field that takes option numbers such as `1,3`. Dismissing one dialog cancels all the
  questions.
- **`custom()` can run without a real terminal, in `tui` mode.** `TuiMainScreen` from `@earendil-works/pi-tui`, over a
  small object that passes its output to `@xterm/headless`, drew the dialogs of `pix-ask`, `pi-ask-question-lite`, and
  `supi-ask-user`, and key presses answered them.

## Permission extensions

Read on 2026-12-22, not run. All nine ask through `select` or `confirm` when there is no terminal:
`@adeildo/pi-ask-permission` 7.3.2, `@brglng/pi-permission-groups` 0.22.0, `@celljs/ta-permission-gate` 4.74.1,
`@gotgenes/pi-permission-system` 56.0.1, `@pi-kit/permissions` 0.5.0, `@xynogen/pix-gate` 0.5.4,
`@zhushanwen/pi-permission` 1.7.4, `pi-permission-system` 0.8.0, and `pi-sandbox` 0.9.0.
