# Node's test runner

Seen on 2026-12-24 and 2026-12-25 with Node 22.19.0 and 26.15.0.

- **A file's top-level `after()` runs after the second test, not the last, when the tests are written as
  `await test(…)`.** Without the `await` it runs at the end, but then the linter reports a floating promise. A shared
  folder that `after()` deletes is gone for the third test, so set it up and delete it in `beforeEach()` and
  `afterEach()`.
- **A file's `afterEach()` runs before a test's own `t.after()`.** What `afterEach()` removes or closes is already gone
  there.
- **A test's `timeout` doesn't end a loop that never gives the event loop a turn.** Awaiting `once(socket, "readable")`
  until `socket.read(n)` returns `n` bytes is one, once only some of them have arrived: the stream answers each new
  listener for what it holds before it reads more, so no timer or I/O runs. Take at most `socket.readableLength` at a
  time instead.
