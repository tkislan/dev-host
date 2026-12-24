import { ContainerModule, type Container } from "inversify";
import { SessionFactory } from "./session-factory.ts";
import { ISessionFactory } from "./types.ts";

const sessionModules: readonly ContainerModule[] = [];

export function createSessionModule(host: Container): ContainerModule {
  return new ContainerModule(({ bind }) => {
    bind<ISessionFactory>(ISessionFactory).toResolvedValue(
      () => new SessionFactory(host, sessionModules),
    );
  });
}
