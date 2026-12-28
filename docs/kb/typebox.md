# TypeBox

Tried on 2026-12-27 on Node 26.15.1 with `typebox` 1.3.27 and 1.4.13, which did the same.

- **`Value.Decode(schema, process.env)` empties the process's environment.** It works on a clone, but `process.env`
  counts as an instance of a class, which TypeBox doesn't clone. It then deleted every variable that the schema doesn't
  name, `PATH` included, and wrote the decoded values back, where Node turned them into strings: a decoded `true` was
  `"true"`, though its type said `boolean`. Pass an object of your own that holds the variables, as `readConfig` does.
- **`Type.Refine(type, check, error)` gives a check its own message.** `Value.Errors` runs all checks of a value, also
  after one has failed, so a later one gets values that an earlier one refused and must not throw. It runs none when the
  value has the wrong type. The errors come in the order in which the checks were added. `Value.Check` stops at the
  first check that fails.
- **A property that is `undefined` isn't a missing one.** `Value.Errors` gives a `required` error only for a property
  that isn't there. For one that is `undefined`, it gives the error of its type, such as `must be string`. An optional
  property may be `undefined`.
- **An error that a `Type.Decode` callback throws comes out as it is**, without the property's name: `new URL()` gave
  only `Invalid URL`. Refuse such values with `Type.Refine` before they are decoded.
- **The error that `Value.Decode` throws for an invalid value holds the values** in its `cause`, and the host's logger
  writes an error's `cause`. Take the messages from `Value.Errors` instead.
