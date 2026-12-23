# Node's WebSocket client

Tried on 2026-12-22 on Linux x64 with Node 22.19.0 and 26.15.0, against a small server that did the handshake itself.
Where no version is named, both did the same.

- **A refused handshake looks like an unreachable server.** The client gets neither the status code nor the body.

  | Node | Events | Error message |
  |---|---|---|
  | 22.19.0 | `error`, and never `close` | `Received network error or non-101 status code.` |
  | 26.15.0 | `error`, then `close` with code 1006 | empty |

- **Node 26.15.0 repeats the handshake once after a 401**, before it fires `error`, so the server sees two attempts.
  After a 403 or a 503 it doesn't, and 22.19.0 never does.
- **An open connection that breaks** fires only `close` with code 1006 on 22.19.0, and `error` before it on 26.15.0.
- **`close()` waits for the other side.** While the server didn't answer, `close` hadn't fired after four minutes, and
  the open socket kept the process running.
- **A close frame from the server isn't enough either.** The client answers it, but `close` fires only once the server
  has ended the TCP connection. With a server that kept it open, nothing had happened after four minutes.
- **`close()` before the connection is open** ends the attempt at once: `error` twice on 22.19.0, `error` and `close` on
  26.15.0.
- **It answers pings by itself**, and no event tells the program about them.
- **The constructor takes headers**: `new WebSocket(url, { headers })`. A header value with a line break makes it throw a
  `TypeError` that quotes the whole value, so an invalid API key has to be refused before that.
- **Node ends an idle connection to a server that vanished after about 72 seconds**, without any code for it: 70.8 to
  72.1 seconds, measured on 2026-12-22 on Linux with 22.19.0 and 26.15.1.
