import { Container, ContainerModule } from "inversify";
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { IHostService, ILogger, type ILifecycle } from "../src/common/types.ts";
import { SessionFactory } from "../src/session/session-factory.ts";
import { ISessionOptions, ISessionService } from "../src/session/types.ts";
import { fakeLogger } from "./fake-logger.ts";

await test("ending a session leaves the other sessions and the host's services running", async () => {
  const logger = fakeLogger();
  const host = new Container({ defaultScope: "Singleton" });
  host.bind<ILogger>(ILogger).toConstantValue(logger);
  host.bind<IHostService>(IHostService).toConstantValue(loggingService(logger, "host"));
  const sessionModule = new ContainerModule(({ bind }) => {
    bind<ISessionService>(ISessionService).toResolvedValue(
      (options: ISessionOptions, sessionLogger: ILogger) =>
        loggingService(sessionLogger, options.directory),
      [ISessionOptions, ILogger],
    );
  });

  const sessions = new SessionFactory(host, [sessionModule]);
  const first = sessions.create("/first");
  sessions.create("/second");
  await first.dispose();
  await new SessionFactory(host, []).create("/without-services").dispose();

  assert.deepEqual(
    logger.info.mock.calls.map((call) => call.arguments),
    [["activate /first"], ["activate /second"], ["dispose /first"]],
  );
});

function loggingService(logger: ILogger, name: string): ILifecycle {
  return {
    activate() {
      logger.info(`activate ${name}`);
    },
    async dispose() {
      await nextTurn();
      logger.info(`dispose ${name}`);
    },
  };
}
