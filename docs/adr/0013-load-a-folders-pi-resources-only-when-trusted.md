# 0013: Load a folder's `.pi` resources only when it is trusted

- Status: Accepted
- Date: 2026-12-26

## Context

A folder can bring its own Pi extensions, settings, skills and prompt templates in `.pi`. The extensions are code that
runs inside the host's process, with the permissions of its user. Pi's CLI asks before it loads them and saves the
answer in `trust.json`. Pi's SDK doesn't ask: [it trusts every folder by default](../kb/pi-sdk.md). The host has nobody
at a terminal to ask either, and it is started in whatever checkout someone works on.

## Decision

The host loads a folder's own Pi resources only when Pi's `trust.json` on the machine says that the folder, or the
closest folder above it with a saved decision, is trusted. Without a saved decision it leaves them out, and the session
runs without them. To trust a folder, start Pi in it and enter `/trust`.

The user's own extensions and settings, in Pi's agent directory, always load.

## Alternatives

- **The SDK's default, trusting every folder.** Nothing to set up, but starting a session in a checkout that someone
  else wrote would run that person's code, before the model has done anything.
- **Never loading them.** The simplest rule, but a project whose sessions need its own extensions would work in a
  terminal and not through the app.
- **Asking in the web UI.** The host can't ask the app anything yet.

## Consequences

- A folder that nobody has trusted behaves differently than in a terminal where someone answered Pi's question for that
  session only. The app isn't told that resources were left out.
- Pi's setting `defaultProjectTrust` doesn't count for the host, not even as `always`.
- Trust doesn't limit what a session can do. Context files such as `AGENTS.md` load either way, and Pi's tools have all
  permissions of the host's user.
