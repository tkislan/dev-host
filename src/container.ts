import { Container } from "inversify";
import { ILogger } from "./common/types.ts";
import { createConnectionModule } from "./connection/service-registry.ts";
import { IConnectionOptions } from "./connection/types.ts";
import { gitModule } from "./git/service-registry.ts";
import { IGitStatusOptions } from "./git/types.ts";
import { createSessionModule } from "./session/service-registry.ts";

export interface HostOptions {
  logger: ILogger;
  gitStatus: IGitStatusOptions;
  connection: IConnectionOptions;
}

/** The caller activates and disposes the services under `IHostService`. */
export function createContainer({ logger, gitStatus, connection }: HostOptions): Container {
  const container = new Container({ defaultScope: "Singleton" });
  container.bind<ILogger>(ILogger).toConstantValue(logger);
  container.bind<IGitStatusOptions>(IGitStatusOptions).toConstantValue(gitStatus);
  container.bind<IConnectionOptions>(IConnectionOptions).toConstantValue(connection);
  container.load(createConnectionModule(container, [gitModule]), createSessionModule(container));
  return container;
}
