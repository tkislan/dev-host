import { ContainerModule, type Container } from "inversify";
import { IHostService } from "../common/types.ts";
import { ISessionsHandler } from "../connection/types.ts";
import { PiSession } from "./pi-session.ts";
import { PiSessions } from "./pi-sessions.ts";
import { SessionFactory } from "./session-factory.ts";
import { ISession, ISessionFactory, ISessionOptions } from "./types.ts";

const piSessionModule = new ContainerModule(({ bind }) => {
  bind<ISession>(ISession).toResolvedValue(
    (options: ISessionOptions) => new PiSession(options),
    [ISessionOptions],
  );
});

/** Loaded into the container of each session. */
export const sessionModules: readonly ContainerModule[] = [piSessionModule];

export function createSessionModule(host: Container): ContainerModule {
  return new ContainerModule(({ bind }) => {
    bind<ISessionFactory>(ISessionFactory).toResolvedValue(
      () => new SessionFactory(host, sessionModules),
    );
    bind<ISessionsHandler>(ISessionsHandler).toResolvedValue(
      (factory: ISessionFactory) => new PiSessions(process.cwd(), factory),
      [ISessionFactory],
    );
    bind<IHostService>(IHostService).toService(ISessionsHandler);
  });
}
