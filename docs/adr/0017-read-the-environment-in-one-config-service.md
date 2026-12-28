# 0017: Read the environment in one config service, with TypeBox

- Status: Accepted
- Date: 2026-12-28

## Context

`src/settings.ts` read four environment variables with checks written by hand, and the sessions read
`PI_CODING_AGENT_SESSION_DIR` themselves, each time they needed it and without any check. Every new setting would have
added another check of its own.

## Decision

`readConfig` in `src/config/config.ts` takes the environment and returns one object, in the shape that the services use:
`missionControl.url`, `host.logLevel` and so on. Each setting in it is a call that names its variable, such as
`parseStringEnv(environment, "DEV_HOST_NAME", { default: hostname })`. The type `IConfig` is inferred from that object.

- `src/config/parse-env.ts` has a function for each type of value: `parseStringEnv`, `parseBooleanEnv`,
  `parseNumberEnv`, `parseIntegerEnv` and `parseEnumEnv`. TypeBox checks all of them but strings, which only must not be
  blank. A variable without a `default` is required, and `{ default: undefined }` makes it optional.
- The app's address and the API key have rules of their own, so each has a function in `config.ts`, without TypeBox.
- Apart from tests, only `src/main.ts` uses `process.env`. It passes it to `readConfig` once, before any service is
  created, because the logger needs its level. The first missing or invalid variable ends the host. The error names the
  variable and never quotes its value.
- The config is bound under `IConfig`. A service that needs a setting takes the whole `IConfig` in its constructor. In
  tests, `fakeConfig` gives every setting a value, and each can be overridden.
- A variable that is set but blank is an error, also `PI_CODING_AGENT_SESSION_DIR`, which Pi's CLI ignores when empty.

Values that don't come from the environment, such as timeouts and the machine's hostname, stay in the options that
`src/main.ts` passes. Variables that Pi's SDK reads itself, such as `PI_CODING_AGENT_DIR`, are left to it, because a
second reading could disagree.

## Alternatives

- **One TypeBox schema for the whole config or for all variables.** Every setting is then written down two or three
  times: in the schema, where its variable is read, and where the error gets the variable's name.
- **[Zod](https://zod.dev) 4.6.7.** Its messages need less code. But it is one more dependency, and TypeBox, which
  already checks the app's messages, does the same with a few lines.
- **Passing each service only the settings it uses.** Constructors would say what they need, but every setting that is
  added would change a registry and the constructor as well.
- **Reporting all invalid settings at once.** It saves restarts while setting up a host, but was not wanted.

## Consequences

- A variable that changes while the host runs has no effect until the next start.
- Every service that takes `IConfig` can read the API key. Never log the object.
