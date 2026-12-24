# 0009: Inject dependencies with Inversify

- Status: Accepted
- Date: 2026-12-24

## Context

`src/main.ts` built the git watcher and the connection to the app by hand, and stopped both through one shared
`AbortSignal`. More features will follow, and each Pi session will need services of its own that end with it. Wired by
hand, every one of them adds to `main.ts`.

## Decision

An [Inversify](https://inversify.io) container creates the services, without decorators
([how the library behaves](../kb/inversify.md)):

- Services are plain classes that get their dependencies through the constructor. Each feature has a registry that binds
  its services with `toResolvedValue`, and `src/container.ts` loads the registries.
- `activate()` starts a service and `dispose()` ends everything it started. Constructors have no side effects.
- Each session gets a child container, with services of its own and access to the host's.
- The host logs through `ConsoleLogger` from `@inversifyjs/logger`, which writes to stdout.

## Alternatives

- **Passing dependencies by hand**, as
  [pi-mission-control's 0018](https://github.com/tkislan/pi-mission-control/blob/main/docs/adr/0018-pass-dependencies-by-hand.md)
  decided for the app. It is less code for today's two services, and the compiler reports whatever is missing. But the
  app builds one set of values that all its handlers share, while the host has to build and end a set for each session.
  With a container, a feature adds its folder and one entry in `src/container.ts`.
- **Inversify with decorators**, as its documentation shows it. Node runs the source directly and can't erase
  decorators, so they would need a loader or a build, against [0002](0002-run-typescript-source-without-a-build.md).

## Consequences

- The typecheck doesn't see a wrong or missing symbol. The tests that start the real program have to prove the wiring.
- The host installs 38 more packages, about 11 MB: 8 for `inversify`, and 30 for the logger, which needs winston as a
  peer dependency.
- All log lines go to stdout, errors included, so redirecting stderr no longer separates the errors.
