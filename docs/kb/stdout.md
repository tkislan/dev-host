# Writing the log to stdout

Seen on 2026-12-24 on Linux x64 with Node 22.19.0 and 26.15.0, through the host's logger, which calls
`process.stdout.write`. Both versions did the same.

- **The first write to a closed pipe (`EPIPE`) or a closed terminal (`EIO`) ends the process with code 1**, unless
  `process.stdout` has an `error` listener. With one, the process kept running.
- **A pipe whose reader hangs doesn't block the process.** After about 280 KB that nobody read, timers still ran and
  `process.exit()` still worked. Node keeps the unread lines in memory.
- **A paused terminal does block it.** After Ctrl-S, the next line that is logged stops the whole process until Ctrl-Q:
  no timer runs, and SIGTERM has no effect until then.
- **`process.exit()` drops what doesn't fit in the pipe.** One line arrived in a pipe that was read only after the exit,
  but only 898 of 5,000. A file got all 5,000.
