import { ContainerModule, type Container } from "inversify";
import { IHostService } from "../common/types.ts";
import { IConfig } from "../config/config.ts";
import { ISessionsHandler } from "../connection/types.ts";
import { IPiSettings } from "../pi-settings/types.ts";
import { PiSession } from "./pi-session.ts";
import { PiSessions } from "./pi-sessions.ts";
import { SessionFactory } from "./session-factory.ts";
import { ISession, ISessionFactory, ISessionOptions } from "./types.ts";

const piSessionModule = new ContainerModule(({ bind }) => {
  bind<ISession>(ISession).toResolvedValue(
    (options: ISessionOptions, config: IConfig, settings: IPiSettings) =>
      new PiSession(options, config, settings),
    [ISessionOptions, IConfig, IPiSettings],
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
      (factory: ISessionFactory, config: IConfig) => new PiSessions(process.cwd(), factory, config),
      [ISessionFactory, IConfig],
    );
    bind<IHostService>(IHostService).toService(ISessionsHandler);
  });
}
