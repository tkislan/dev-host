# Inversify and its logger

Tried on 2026-12-24 on Linux x64 with `inversify` 8.3.1, `@inversifyjs/logger` 2.0.2 and winston 3.19.0, on Node 22.19.0
and 26.15.0. Where no version is named, both did the same.

## The container

- **A decorator doesn't run from source.** Node stops with `SyntaxError: Invalid or unexpected token`, for `@injectable`
  on a class and for `@inject` on a parameter. `--experimental-transform-types` didn't help on 22.19.0, and 26.15.0 has
  no such option.
- **`toResolvedValue(factory, identifiers)` needs no decorators**, and TypeScript 7.0.2 checks only part of it. One
  identifier too few or too many is an error, and so is a class that doesn't fit its parameter. Swapped symbols pass.
  The type in `bind<T>(symbol)` is compared with what the factory returns, but nothing ties it to the symbol.
- **A symbol without a binding fails when the service is created**, with `No bindings found for service: "Symbol(…)"`. A
  symbol bound to a value of the wrong type causes no error there.
- **`getAll` on a child container returns the parent's services when the child has none** under that identifier. They
  are the same instances, so disposing them stops the parent's. When neither has any, it returns `[]`, where `get`
  throws.
- **A parent's singleton can keep a child's dependency.** When it is first resolved through a child that binds the same
  identifier as one of its dependencies, it gets the child's, and the parent returns that instance from then on
  ([documented](https://inversify.io/docs/fundamentals/di-hierarchy/)).
- **A child container doesn't inherit `defaultScope`.** Without its own it is transient: two `get` calls returned two
  objects, also for a service from a module that the child loaded. On 2026-12-24
  [the documentation](https://inversify.io/docs/api/container/) said that options "will be shared by child containers
  created from the Container if you do not provide options for them".
- **`toService` gives the same singleton under a second identifier.** The service was constructed once.

## `ConsoleLogger`

- **It prints only `info`, `warn` and `error`, all to stdout.** It drops `http`, `verbose`, `debug` and `silly` without
  an error, even when `logTypes` lists them.
- **It always colors the lines**, also when stdout is a file, and in a pipe with `NO_COLOR=1`.
- **It writes to `process.stdout` directly.** Without an `error` listener there, the first write to a closed pipe
  (`EPIPE`) or a closed terminal (`EIO`) ended the process with code 1. With `console.log`, the second write did. With
  the listener, the process kept running.
- **A line logged right before `process.exit()` arrives if it fits in the pipe.** It arrived in a file, and in an empty
  pipe that was read only after the exit. A full pipe got nothing, and of 2,000 lines written while nobody read, 786
  arrived.
- **A message with a token such as `%s`, `%d` or `%%` loses the logger's name.** The text stays as it is, but the line
  starts with `[InversifyJS]`. `100% sure` and `file%20name` weren't affected.
