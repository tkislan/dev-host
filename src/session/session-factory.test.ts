import { Container, ContainerModule } from "inversify";
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { fakeLogger } from "../common/fake-logger.ts";
import { ILogger } from "../common/types.ts";
import { fakeConfig } from "../config/fake-config.ts";
import { PiSettings } from "../pi-settings/pi-settings.ts";
import { PiSession } from "./pi-session.ts";
import { SessionFactory } from "./session-factory.ts";
import { ISession, ISessionOptions } from "./types.ts";

await test("gives each session the host's services, and one instance of each service of its own", () => {
  const logger = fakeLogger();
  const host = new Container({ defaultScope: "Singleton" });
  host.bind<ILogger>(ILogger).toConstantValue(logger);
  const IPart = Symbol("IPart");
  const createSession = mock.fn(
    (options: ISessionOptions, _logger: ILogger, _part: object, _samePart: object) =>
      new PiSession(options, fakeConfig(), new PiSettings("/agent")),
  );
  const sessionModule = new ContainerModule(({ bind }) => {
    bind<object>(IPart).toResolvedValue(() => ({}));
    bind<ISession>(ISession).toResolvedValue(createSession, [
      ISessionOptions,
      ILogger,
      IPart,
      IPart,
    ]);
  });
  const factory = new SessionFactory(host, [sessionModule]);
  const options = { directory: "/folder", prompt: "hi", onEnded() {} };

  factory.create(options);
  factory.create(options);

  const [first, second] = createSession.mock.calls;
  assert.equal(first?.arguments[1], logger);
  assert.equal(first?.arguments[2], first?.arguments[3]);
  assert.notEqual(first?.arguments[2], second?.arguments[2]);
});
