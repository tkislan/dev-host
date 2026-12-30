# 0015: A session is one object that starts and ends itself

- Status: Accepted, extended by [0018](0018-queue-prompts-in-pi.md), which sends a session further prompts, and opens a
  stored one again as a new object
- Date: 2026-12-27

## Context

The host runs many Pi sessions at the same time. [0009](0009-inject-dependencies-with-inversify.md) gives each session a
child container, and has `startServices` start and stop the services in it with `activate()` and `dispose()`, as it does
for the host's own. A Pi session doesn't fit that. Pi can refuse its prompt a while after the start, which is an answer
for the app and no reason to end the host. And a session ends by itself when its run is over.

## Decision

- Each session is one object, `ISession`, the root of its own child container. `ISessionFactory` builds the container
  and returns the session.
- It is `starting` until Pi has accepted the prompt, then `running` until Pi's runtime is disposed, then `ended`. Only
  the session itself creates, uses and disposes Pi's runtime.
- `start()` finishes when Pi has accepted the prompt, and rejects when Pi refuses it. `stop()` asks the session to end,
  and finishes when it has.
- `PiSessions` holds every session from the moment it is asked for until it has ended. It answers the app's calls, and
  starts no session once the host is stopping.
- A session is listed as soon as Pi has accepted its prompt, also before Pi has stored it. The app has its ID by then,
  and people look at the list to see whether a start worked ([pi-mission-control's
  0048](https://github.com/tkislan/pi-mission-control/blob/main/docs/adr/0048-start-and-read-sessions.md)).
- What belongs to one session is bound in a session module under its own symbol, and `PiSession` takes it in its
  constructor. The session starts and ends its parts, in the order they need.

## Alternatives

- **One class for all sessions, with a promise for the starts in progress.** It was built first. A session that was
  still starting couldn't be stopped by itself, so a stop had to wait for all of them before it ended a running command.
- **The session as a service with `activate()` and `dispose()`.** `activate()` has returned when Pi refuses the prompt,
  so the refusal would need another way back to the caller. And a `dispose()` from outside can meet a session that is
  just ending by itself: the extensions are then told twice that it ends.
- **No container for a session.** About 50 lines less while a session is a single object. But what a session will send
  to the app needs `IAppConnection`, which `PiSessions` can't pass on: the connection takes `PiSessions`, and [Inversify
  refuses the circle](../kb/inversify.md). A session's container can take it from the host's.

## Consequences

- Stopping the host has no time limit. An extension's handler that hangs holds it up. When nothing else keeps Node
  running, such as while the handler waits for a promise that nothing resolves, Node ends the host with exit code 13.
- A session that fails after Pi has accepted its prompt still ends the host, and every other session with it (0009).
