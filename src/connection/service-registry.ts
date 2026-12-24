import { ContainerModule, type Container } from "inversify";
import { IHostService, ILogger } from "../common/types.ts";
import { AppConnection } from "./app-connection.ts";
import { RegisteredServicesFactory } from "./registered-services-factory.ts";
import { IConnectionOptions, IRegisteredServicesFactory } from "./types.ts";

export function createConnectionModule(
  host: Container,
  registeredServiceModules: readonly ContainerModule[],
): ContainerModule {
  return new ContainerModule(({ bind }) => {
    bind<IRegisteredServicesFactory>(IRegisteredServicesFactory).toResolvedValue(
      () => new RegisteredServicesFactory(host, registeredServiceModules),
    );
    bind<IHostService>(IHostService).toResolvedValue(
      (
        options: IConnectionOptions,
        registeredServices: IRegisteredServicesFactory,
        logger: ILogger,
      ) => new AppConnection(options, registeredServices, logger),
      [IConnectionOptions, IRegisteredServicesFactory, ILogger],
    );
  });
}
