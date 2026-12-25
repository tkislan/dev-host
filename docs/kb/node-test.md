# Node's test runner

Seen on 2026-12-24 with Node 22.19.0 and 26.15.0.

- **A file's top-level `after()` runs after the second test, not the last, when the tests are written as
  `await test(…)`.** Without the `await` it runs at the end, but then the linter reports a floating promise. A shared
  folder that `after()` deletes is gone for the third test, so set it up and delete it in `beforeEach()` and
  `afterEach()`.
