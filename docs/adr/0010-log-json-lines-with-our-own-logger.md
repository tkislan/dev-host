# 0010: Log JSON lines with the host's own logger

- Status: Accepted
- Date: 2026-12-24

## Context

The host logs a few lines about its connection and the git checkout. They should be JSON on stdout, with a timestamp, a
level and a level to filter by, and shouldn't bring many packages.

## Decision

The host has its own logger, `src/common/json-logger.ts`. It writes one JSON object per line to stdout, errors included,
with `time`, `level`, `message` and any extra fields. `DEV_HOST_LOG_LEVEL` sets the least severe level that is logged.
Services only know the interface `ILogger`, so a library can replace the logger without changing them.

## Alternatives

The packages were tried in small programs on 2026-12-24, with Node 22.19.0 and 26.15.0.

- **[pino](https://github.com/pinojs/pino) 10.4.0.** The most used, with 13 packages. With its default output, the
  program froze after its terminal closed, and couldn't exit while nobody read a full pipe. Given `process.stdout` to
  write to, it did neither. It's the first choice if the host ever needs more than this logger.
- **[LogTape](https://github.com/dahlia/logtape) 2.4.3.** One package, but it treats braces in a message as a
  placeholder and turned `{quota} exceeded` into `undefined exceeded`. The host logs text from the server.
- **[tslog](https://github.com/fullstack-build/tslog) 5.5.1.** One package, but it left out an error that was passed as
  a field, without a warning.
- **`@inversifyjs/logger` 2.0.2.** 30 packages, because it needs winston. Its JSON option prints several lines that
  aren't valid JSON, and it has no level setting.
- **`node:logger`**, Node's own. Only in nightly builds of Node 28, behind a flag.

## Consequences

- The host maintains the logger. Redaction, files or remote targets would be its own work, or the reason for a library.
- Redirecting stderr doesn't separate the errors. Filter by `level` instead.
- A field that can't be written as JSON, such as an object that contains itself, costs the line all its extra fields.
  The message is still logged.
- When nobody reads the log and about 1 MB of it waits in the host's memory, the host drops new lines. It logs how many
  before the next line it writes. Holding them all would fill its memory, and waiting for the reader would stop every
  session.
