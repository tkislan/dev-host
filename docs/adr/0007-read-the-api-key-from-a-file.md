# 0007: Read the API key from a file

- Status: Accepted
- Date: 2026-12-22

## Context

The host signs in to the app with a user's API key, which someone has to give it on each machine. Sessions run in the
host's process ([0005](0005-run-sessions-through-the-pi-sdk.md)), and Pi's `bash` tool passes that process's environment
to every command.

## Decision

`MISSION_CONTROL_API_KEY_FILE` holds the path of a file, and the file holds only the key. The host reads it once, when
it starts, and removes the whitespace around the key.

An error about the file names the variable, never the path or the content, because someone may set the variable to the
key itself by mistake.

## Alternatives

- **The key in a variable.** One step less to set up, but every session would inherit it, and a command that prints the
  environment would put it into a transcript.
- **A variable that the host deletes after reading it.** Sessions wouldn't inherit it, but on Linux other programs of
  the same user could still read it in `/proc/<pid>/environ`.

## Consequences

This prevents accidents, not attacks: a session runs as the same user as the host, so it can still read the file.

A new key takes effect when the host restarts.
