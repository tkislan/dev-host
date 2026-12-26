import { ContainerModule, type Container } from "inversify";
import { IHostService } from "../common/types.ts";
import { ISessionsHandler } from "../connection/types.ts";
import { PiSessions } from "./pi-sessions.ts";
import { SessionFactory } from "./session-factory.ts";
import { ISessionFactory } from "./types.ts";

const sessionModules: readonly ContainerModule[] = [];

export function createSessionModule(host: Container): ContainerModule {
  return new ContainerModule(({ bind }) => {
    bind<ISessionFactory>(ISessionFactory).toResolvedValue(
      () => new SessionFactory(host, sessionModules),
    );
    bind<ISessionsHandler>(ISessionsHandler).toResolvedValue(() => new PiSessions(process.cwd()));
    bind<IHostService>(IHostService).toService(ISessionsHandler);
  });
}
