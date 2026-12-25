# Node's WebSocket client

Tried on 2026-12-22, 2026-12-24 and 2026-12-25 on Linux x64 with Node 22.19.0 and 26.15.0, against a small server that
did the handshake itself. Where no version is named, both did the same.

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
  26.15.0. The first `error` fires before `close()` returns.
- **After `close()`, no message arrives**: what the server sends then fires no `message` event.
- **`send()` throws only while connecting.** While the socket is closing, or once it has closed, it drops the message.
- **Waiting for `bufferedAmount` to be 0 doesn't keep the way free for other messages.** It counts only what Node still
  holds, and what the system has already taken goes out first. When the host sent a 5 MiB answer this way, through a
  proxy that forwarded 512 KiB a second, a listing requested after 1 second was answered 4 ms before the end of the
  transfer, which took about 10 seconds. With socket buffers of 16 KiB on the proxy, instead of the system's sizes, it
  took 3.7 seconds. The host therefore waits for the app's confirmations instead
  ([pi-mission-control's 0045](https://github.com/tkislan/pi-mission-control/blob/main/docs/adr/0045-send-file-contents-in-binary-frames.md)),
  and the same listing took 0.46 and 0.43 seconds. Measured on 2026-12-25 with the real app and Node 26.15.0.
- **`send()` queues everything at once.** After 80 calls with 64 KiB each, `bufferedAmount` was 5 MiB, and a message
  sent one turn of the event loop later arrived after all 80. When each piece was sent only once `bufferedAmount` was 0,
  such a message arrived after the first piece, also while the server didn't read for 300 ms.
- **No event tells when the queue is empty**, so a sender that waits for this has to poll `bufferedAmount`. To a peer
  that read, 80 pieces of 64 KiB sent this way took about 100 ms with a 1 ms timer between looks, and about 10 ms with
  `setImmediate`, which keeps the CPU busy while it waits.
- **With a peer that stopped reading, `bufferedAmount` stayed above 0** once the system's buffers were full, after
  2.6 MiB here. It was 0 after the connection was destroyed, although the
  [standard](https://websockets.spec.whatwg.org/#dom-websocket-bufferedamount) says that it doesn't reset on close.
- **Senders that each wait for `bufferedAmount` to be 0 take turns only while the system's send buffer is large.** On
  loopback, the pieces of two and of four answers alternated one by one. With the sender's buffer set to 16 KiB
  (`SO_SNDBUF`, through an `LD_PRELOAD` shim) and a server that read 4 MiB a second, three answers of 5 MiB were sent in
  runs of up to 42 pieces of one answer, and one answer got no piece for 1.6 seconds. With 32 KiB, six answers and
  256 KiB a second, one got none for 22.6 seconds. The app fails a call after 60 seconds without a message of it.
- **A binary message arrives as a `Blob`** unless `binaryType` is `"arraybuffer"`.
- **It answers pings by itself**, and no event tells the program about them.
- **A pong overtakes what a message makes the program send a microtask later**, such as the content that a confirmation
  releases. For a message followed by a ping, the pong came first in all 400 tries on each version, and what the
  program sent without an `await` came before the pong. A test that pings to prove that nothing more is sent has to ping
  again after the first pong: the second one came last every time.
- **The constructor takes headers**: `new WebSocket(url, { headers })`. A header value with a line break makes it throw a
  `TypeError` that quotes the whole value, so an invalid API key has to be refused before that.
- **Node ends an idle connection to a server that vanished after about 72 seconds**, without any code for it: 70.8 to
  72.1 seconds, measured on 2026-12-22 on Linux with 22.19.0 and 26.15.1.

## Message sizes

- **The app's server takes at most 16 MiB from a host in one frame**, and 64 MiB in one message split into several
  frames: axum's defaults. Measured on 2026-12-24 against the server: in one frame, 15 MiB was accepted and 17 MiB cut
  the connection; split into frames, 18 MiB was accepted and 65 MiB was not. Node 26.15.1's client was disconnected when
  it sent 17 MiB in one message.
- **Node sends a message as one frame**, seen with 17 MiB, so 16 MiB is the most the host can send in one message.
- **Node 26.15.1 received a message of 100 MB** but closed the connection at 200 MB.
