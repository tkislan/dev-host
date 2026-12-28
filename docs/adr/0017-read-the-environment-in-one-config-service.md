# 0017: Read the environment in one config service, with TypeBox

- Status: Accepted
- Date: 2026-12-28

## Context

`src/settings.ts` read four environment variables with checks written by hand, and the sessions read
`PI_CODING_AGENT_SESSION_DIR` themselves, each time they needed it and without any check. Every new setting would have
added another check of its own.

## Decision

`src/config/config.ts` has one TypeBox schema, which describes the config as the services use it: `missionControl.url`,
`host.logLevel` and so on. The type `IConfig` comes from that schema.

- `readConfig` passes the environment variables into the schema, once, when the host starts. It runs before any service
  is created, because the logger needs its level. A missing or invalid setting ends the host. The error names the
  variable of one of them, because that is what the user has set, and never quotes its value.
- `setting-types.ts` has functions for types of settings, such as `url()` and `integer({ min: 1 })`, and the texts of
  their errors. A setting with a fixed list of values uses TypeBox's own `Type.Enum`.
- The config is bound under `IConfig`. A service that needs a setting takes the whole `IConfig` in its constructor. In
  tests, `fakeConfig` gives every required setting a default, and each can be overridden.
- A variable that is set but blank is an error, also `PI_CODING_AGENT_SESSION_DIR`, which Pi's CLI ignores when empty.

Values that don't come from the environment, such as timeouts and the machine's hostname, stay in the options that
`src/main.ts` passes. Variables that Pi's SDK reads itself, such as `PI_CODING_AGENT_DIR`, are left to it, because a
second reading could disagree.

## Alternatives

- **A schema of the environment variables**, whose result is then mapped to the config. The config needs a second
  definition, and TypeBox gets `process.env`, which it empties ([how](../kb/typebox.md)). A copy avoids that, but it is
  case-sensitive on Windows too, where [`process.env` isn't](https://nodejs.org/api/process.html#processenv).
- **[Zod](https://zod.dev) 4.6.7.** Its messages need less code. But it is one more dependency, and TypeBox, which
  already checks the app's messages, does the same with a few lines.
- **Passing each service only the settings it uses.** Constructors would say what they need, but every setting that is
  added would change a registry and the constructor as well.
- **Reporting all invalid settings at once.** It saves restarts while setting up a host, but was not wanted.

## Consequences

- A variable that changes while the host runs has no effect until the next start.
- Every service that takes `IConfig` can read the API key. Never log the object.
