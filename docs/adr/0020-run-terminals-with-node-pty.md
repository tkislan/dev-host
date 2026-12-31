# 0020: Run terminals with node-pty and a screen on the host

- Status: Accepted
- Date: 2026-12-31

## Context

The web UI opens terminals on a host. A terminal goes on while nobody looks at it, and shows its current screen when it
is opened again. [pi-mission-control's 0058](https://github.com/tkislan/pi-mission-control/blob/main/docs/adr/0058-open-terminals-from-the-web-ui.md)
says what the app and the host agree on.

## Decision

The host runs the shells itself, in `src/terminal/`, with three packages:

- **[`node-pty`](https://github.com/microsoft/node-pty) 1.2.0-beta.19** starts the user's login shell in the folder the
  host was started in. It is Microsoft's own package, which VS Code uses.
- **[`@xterm/headless`](https://github.com/xtermjs/xterm.js) 6.0.0** keeps the screen of each terminal, with the last
  1,000 lines above it. It is xterm.js, which the browser uses too, without a display.
- **`@xterm/addon-serialize` 0.14.0** turns that screen into text for a browser that opens the terminal.

The shell waits until the screen has taken in its output, and while more than 256 KiB is unsent. What the libraries do
is in [the notes on terminals](../kb/terminals.md).

## Alternatives

- **`node-pty` 1.1.0**, the latest stable version. It has no binaries for Linux, so every machine would need a compiler.
- **[`@lydell/node-pty`](https://github.com/lydell/node-pty).** The same code with a package for each platform, so it is
  much smaller. But one person repackages it, and a package that runs shells should come from its authors.
- **Sending the raw output again instead of a screen.** It needs no xterm.js on the host. But the start of a long output
  has to be dropped at some point, and with it the modes that a program such as `vi` set there.
- **tmux.** Terminals would survive a restart of the host. But every machine would need it, and its keys and settings
  would come between the user and the shell.

## Consequences

- Terminals end with the host. It sends the shells SIGHUP, as a closed terminal window does, and kills those that are
  left after 2 seconds.
- Terminals share the main thread with the sessions ([0005](0005-run-sessions-through-the-pi-sdk.md)). An error that
  xterm.js throws while it reads output ends the host. The two that are known are avoided, but another one would still
  end it.
- A shell gets the host's environment, as a session's commands do. The API key isn't in it.
- A shell or folder that is missing ends only the terminal, with the reason on its screen. When the system can't start
  another process at all, the host ends, as after any failure that isn't expected.
- The host installs 4 more packages, about 29 MB. Most of it is `node-pty`'s binaries for all platforms.
- `node-pty` is a beta. Renovate offers the next betas of 1.2.0, and doesn't go back to 1.1.0.
