# 0017: Read the environment in one config service, with TypeBox

- Status: Accepted
- Date: 2026-12-27

## Context

`src/settings.ts` read four environment variables with checks written by hand, and the sessions read
`PI_CODING_AGENT_SESSION_DIR` themselves, each time they needed it and without any check. Every new setting would have
added another check of its own.

## Decision

`src/config/` is the only place that reads the host's environment variables:

- `readConfig` checks them against one TypeBox schema when the host starts, before any service is created, because the
  logger needs its level. A missing or invalid variable ends the host. The error names only one, missing ones first, and
  never quotes its value.
- `environment.ts` has a function for each type of value, such as `boolean()` and `integer({ min: 1 })`, with an error
  message of its own.
- The result is bound under `IConfig`, grouped by the prefix of the variables. A service that needs a setting takes the
  whole `IConfig` in its constructor. In tests, `fakeConfig` gives every value a default, and each can be overridden.
- A variable that is set but blank is an error, also `PI_CODING_AGENT_SESSION_DIR`, where Pi's CLI uses its default.

Values that don't come from the environment, such as timeouts and the machine's hostname, stay in the options that
`src/main.ts` passes. Pi's own variables, such as `PI_CODING_AGENT_DIR`, stay Pi's: its SDK reads them itself, and a
second reading could disagree with it.

## Alternatives

- **[Zod](https://zod.dev) 4.6.7.** Its messages need less code, and it reported a bad URL under the variable's name
  where TypeBox's decoder threw a bare `Invalid URL`. But it is one more dependency, and TypeBox, which already checks
  the app's messages, does the same with a few lines ([what to watch for](../kb/typebox.md)).
- **Passing each service only the values it uses.** Constructors would say what they need, but every setting that is
  added would change a registry and the constructor as well.
- **Reporting all invalid variables at once.** It saves restarts while setting up a host, but was not wanted.

## Consequences

- A variable that changes while the host runs has no effect until the next start.
- Every service that takes `IConfig` can read the API key. Never log the object.
