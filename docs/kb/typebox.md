# TypeBox

Tried on 2026-12-27 and 2026-12-28 on Node 26.15.1 with `typebox` 1.3.27.

- **`Value.Decode(schema, process.env)` empties the process's environment.** It works on a clone, but `process.env`
  counts as an instance of a class, which TypeBox doesn't clone. It then deleted every variable that the schema doesn't
  name, `PATH` included, and wrote the decoded values back, where Node turned them into strings. Never pass
  `process.env` to it.
- **`Value.Convert` accepts too much for a setting.** For a number, it turned a blank text into `0` and `"true"` into
  `1`, and for an integer `"1.5"` into `1`. `parse-env.ts` converts with `Number()`, and TypeBox only checks the result.
- **The error that `Value.Decode` throws for an invalid value holds the values** in its `cause`, and the host's logger
  writes an error's `cause`. Take the messages from `Value.Errors` instead.
