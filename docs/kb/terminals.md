# Running terminals in the host

Tried on 2026-12-21 and 2026-12-22 on Linux x64 with Node 26.15.1, using `node-pty`, `@xterm/headless` 6.0.0, and
`@xterm/addon-serialize` 0.14.0. The browser's side wasn't tried.

- **`node-pty` 1.1.0 has no Linux binaries**, so installing it needs a compiler. `1.2.0-beta.19` contains them for x64
  and arm64, and ran after `npm install --ignore-scripts`. On 2026-12-22, 1.1.0 was still the latest stable version.
- **A second viewer can get the current screen instead of the whole output.** The host feeds the output to
  `@xterm/headless` too, and `serialize()` returns the screen as text. With `less` open full-screen, 331 bytes
  restored it exactly.
- **Fast output takes the main thread, which every session shares**
  ([0005](../adr/0005-run-sessions-through-the-pi-sdk.md)). `yes` came through at 27 MB/s and used all of it, though
  timers ran at most 3 ms late. `pause()` stopped the output completely, so the host can wait until the browser has
  drawn what it was sent ([xterm.js on flow control](https://xtermjs.org/docs/guides/flowcontrol/)).
