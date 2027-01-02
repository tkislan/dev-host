# Running terminals in the host

Tried from 2026-12-21 to 2027-01-01 on Linux x64 with `node-pty` 1.2.0-beta.19, `@xterm/headless` 6.0.0 and
`@xterm/addon-serialize` 0.14.0, on Node 22.19.0 and 26.15.1. Where no version is named, both did the same. Why the
host uses them is in [0020](../adr/0020-run-terminals-with-node-pty.md).

## node-pty

- **1.1.0 has no Linux binaries**, so installing it needs a compiler. On 2026-12-31 it was still the latest stable
  version. `1.2.0-beta.19` contains them for x64 and arm64. They are for glibc, and there the install scripts aren't
  needed: the tests passed after `npm ci --ignore-scripts`.
- **`onExit` runs before the callback of the last `screen.write`**, because xterm.js takes in output on a timer. The end
  of a terminal therefore has to be sent from the callback of another, empty `write`. `terminals.test.ts` fails without
  that.
- **`resize` throws shortly before `onExit`**: `ioctl(2) failed, EBADF`. node-pty has closed the terminal by then. With
  a resize on every turn of the event loop, it happened at the end of 99 of 100 shells. `write` doesn't throw there. But
  input that still waits is written to the closed descriptor once more: that prints `Unhandled pty write error` to
  stderr, or lands in a file that the host has opened since (3 of 150 under heavy load).
- **On Node 22.19.0, a shell that prints much and exits at once loses the end of it.** libuv 1.51.0 reports the end
  after a read that didn't take everything
  ([libuv#4992](https://github.com/libuv/libuv/issues/4992), fixed in 1.52.0). After `seq 1 3000; exit`, the end was
  missing in 155 of 200 terminals of the host, and in 77 of 200 when it didn't pause the shell for each piece. With
  `seq 1 300` it was missing in none, nor in any case on 26.15.1, which has libuv 1.52.1.
- **A pause of more than 200 ms at a shell's end loses output too**, on both versions: node-pty then closes the
  terminal, read or not. With a pause of a second, the end was missing in 20 of 20 runs. The host pauses a shell while
  more than 256 KiB is unsent, but not once its process is gone. On a connection with 5 Mbit/s, 13 of 100 shells that
  printed 600 to 1,400 KB lost the end before, and none of 100 with that.
- **`write` waits for the event loop while an earlier write isn't reported as done.** Code that types and then blocks
  the loop until the shell reacts can therefore wait forever. A test that did so timed out once in 40 runs on an
  overloaded machine, and also when `fs.write` was made to report 400 ms late.
- **Input that a program doesn't read keeps the main thread busy.** node-pty tries again on every turn of the event loop
  once the system's buffer is full. Lines of 4 KB pasted into `sleep` cost nothing, and 16 KB half a core or more until
  the program ended. From 8 KB on, Ctrl-C didn't reach the program either, so it has to be ended from another terminal.
- **A missing shell or folder isn't an error.** The terminal shows `execvp(3) failed.` or `chdir(2) failed.` and ends.
  Only when the system refuses another process does `spawn` throw: `forkpty(3) failed.` The host then logs that and ends
  only the terminal. This was tried with `prlimit --nproc` on the host's process. No test covers it, because it would
  need that limit on the tests' own process.
- **`kill()` sends SIGHUP to the shell only, and the shell can go on.** bash ended within milliseconds, also with a
  program in the foreground. But it went on after `trap '' HUP`, and in 6 of 1,000 tries when the signal came right
  after a command. A second SIGHUP ended all 6.
- **Programs that the host starts with `child_process` inherit the open terminals' file descriptors**, seen in
  `/proc/self/fd` of such a program. If the host crashes while one of them goes on, such as a dev server that Pi
  started, the terminals' shells go on unseen until it ends. After a normal stop they don't. The fix belongs in node-pty
  ([node-pty#986](https://github.com/microsoft/node-pty/pull/986)).

## The screen on the host

- **A second viewer can get the current screen instead of the whole output.** The host feeds the output to
  `@xterm/headless` too, and `serialize()` returns the screen as text. With `less` open full-screen, 331 bytes
  restored it exactly.
- **`serialize()` doesn't give everything that a browser needs.** It leaves out the format of mouse reports
  (`ESC [?1006h`), the scroll region, a hidden cursor, and the start of an escape sequence at the end of the last
  output. And it puts the cursor a column too far left when the last row is full, as with `tmux`'s status line. The host
  adds all of these to the redraw but the scroll region:
  - During colored output, 2,820 of 2,820 redraws with the output after them gave the right screen in xterm.js, and 3 of
    892 a wrong one before. The host looks for the unfinished sequence only in the last 64 KB. A picture is one sequence
    of megabytes, and searching all of it on every read took 2.6 seconds for 20 MB.
  - The host follows only `ESC [?25h` and `ESC [?25l` for the cursor. `reset` shows a hidden one with `ESC [!p`, and the
    next redraw hides it again.
- **The headless screen answers programs' questions, but not those about colors.** It gave the cursor's position, the
  device attributes and the state of a mode. For OSC 4, 10, 11 and 12 it sent nothing, while xterm.js in Chromium
  answered all four.
- **`logLevel` has to be `"off"`.** With the default, 1 MB of random bytes printed 4.9 MB of parser errors to stderr.
- **An error in xterm.js ends the host**, because it is thrown from a timer. Two causes are known, and the host avoids
  both. With that, about 6,100 screens with random output and resizes ran into no other error:
  - `ESC [1J` or `ESC [?1J` in the last cell while there is no scrollback
    ([xterm.js#6196](https://github.com/xtermjs/xterm.js/issues/6196)). The host skips these sequences there.
  - A window that gets smaller before a full-screen program starts. xterm.js keeps the old height for the program's
    screen while that is empty, so the screen collects a scrollback. Once the window grows again, scrolling can throw
    `start argument out of range`. vim ended the host that way in 3 of 10 combinations of sizes and edits, and left a
    wrong screen on the host in 5 more. The host therefore resizes its screen by a row and back when such a program
    starts, which the shell doesn't notice.
- **A sequence with a huge count blocks the main thread.** `ESC [100000000b`, which repeats a character, took 7.6
  seconds and 470 MB. With a count of 2 billion, seven of the sequences that take one needed more than 4 seconds: `b`,
  `I`, `L`, `M`, `S`, `T` and `Z`. The others took 1 or 2 ms. A file made for this can hold such
  counts, so the host skips these seven when the count is larger than the window. vim sends one that is a little too
  large right after the window got smaller, such as `ESC [25L` with 21 rows, and then draws everything again.
- **A long list of colors blocks it too.** xterm.js handles OSC 4 at its end, in quadratic time: 400 KB took between 5
  and more than 20 seconds. The host skips OSC 4, because its screen doesn't show colors. Long sequences of the other
  kinds took less than 0.1 seconds (12 more OSC numbers, DCS, APC and CSI, 400 KB each).
- **xterm.js lets other work run only between two writes**, and one read from the shell can have 47 KB. Full of `ESC c`,
  the slowest short sequence that is left, 64 KB in one write blocked for 0.9 seconds in a window of 80 x 24 and 6.3 in
  one of 300 x 100. The host therefore writes pieces of 512 characters: the longest block was 19 and 90 ms, and all of
  it took about as long as before. With pieces of 4 KB it was 77 and 422 ms.

## Load

- **Fast output takes the main thread, which every session shares**
  ([0005](../adr/0005-run-sessions-through-the-pi-sdk.md)). Without a pause, `yes` used all of it. The host pauses the
  shell until each read is on its screen: `yes` then used 28% (47% on a busy machine), at 4 MB/s, and timers ran at most
  15 ms late. `pause()` stopped the output completely, so the host can also wait until the output has been sent
  ([xterm.js on flow control](https://xtermjs.org/docs/guides/flowcontrol/)).
