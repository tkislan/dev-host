# 0018: Queue further prompts in Pi, and open a session again for each run

- Status: Accepted
- Date: 2026-12-30

## Context

The app can send a prompt to a session that exists already ([pi-mission-control's
0055](https://github.com/tkislan/pi-mission-control/blob/main/docs/adr/0055-send-prompts-to-existing-sessions.md)). If
the agent is working, the prompt waits until it has finished. If the session has ended, the prompt continues it. Until
now, a session took one prompt and ended with its run ([0015](0015-a-session-starts-and-ends-itself.md)).

## Decision

- A prompt for a working agent goes into Pi's own follow-up queue. The host keeps no queue. It reads the prompts that
  wait from Pi when the app reads the session.
- Pi runs them inside the active run, so a session still ends when its run is over, which is after the last of them.
- A prompt for a session that has ended opens the stored session again, as a new `ISession` with the same ID and file.
- A prompt that arrives while a run is ending waits until the session has ended, and then continues it. Pi doesn't
  queue it any more at that point ([what Pi does](../kb/pi-sdk.md)).
- A prompt waits at most 50 seconds for a session that is starting or ending, and then fails with `timedOut`. The host
  doesn't send it afterwards. The app gives up after 60 seconds, and couldn't tell whether the prompt arrived. Opening
  a stored session again has no limit, and neither has the time Pi takes to accept the prompt.
- `PiSessions` puts a continued session into its map before it waits for anything. A second prompt finds it there and
  doesn't open the file again, so no two sessions of one host write to the same file.

## Alternatives

- **A queue held by the host**, which gives Pi the next prompt when a run is over. It would keep the prompts in order
  when Pi's extensions intervene at the end of a run, for about 25 more lines. The user chose to use Pi as it is, as
  someone at Pi's CLI does.
- **Keeping the session open between runs.** The next prompt would start faster. But the host would have to decide when
  to close a session, and Pi's cache warming can make paid requests while one is open (an
  [open question](../README.md)). A stored session has to be opened again after a restart of the host anyway.

## Consequences

- The prompts that wait are only in memory. When the host stops, they are lost.
- Pi's extensions see each of these prompts, and can change, hold up or consume it. The host doesn't make up for that.
- Each prompt for an ended session loads Pi's settings and extensions again, as a new session does.
