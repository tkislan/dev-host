import { Container } from "inversify";
import { ILogger } from "./common/types.ts";
import { IConfig } from "./config/config.ts";
import { connectionModule } from "./connection/service-registry.ts";
import { IConnectionOptions } from "./connection/types.ts";
import { filesModule } from "./files/service-registry.ts";
import { gitModule } from "./git/service-registry.ts";
import { IGitStatusOptions } from "./git/types.ts";
import { githubModule } from "./github/service-registry.ts";
import { piSettingsModule } from "./pi-settings/service-registry.ts";
import { createSessionModule } from "./session/service-registry.ts";
import { terminalModule } from "./terminal/service-registry.ts";

export interface HostOptions {
  config: IConfig;
  logger: ILogger;
  gitStatus: IGitStatusOptions;
  connection: IConnectionOptions;
}

/** The caller activates and disposes the services under `IHostService`. */
export function createContainer({ config, logger, gitStatus, connection }: HostOptions): Container {
  const container = new Container({ defaultScope: "Singleton" });
  container.bind<IConfig>(IConfig).toConstantValue(config);
  container.bind<ILogger>(ILogger).toConstantValue(logger);
  container.bind<IGitStatusOptions>(IGitStatusOptions).toConstantValue(gitStatus);
  container.bind<IConnectionOptions>(IConnectionOptions).toConstantValue(connection);
  container.load(
    gitModule,
    githubModule,
    filesModule,
    connectionModule,
    piSettingsModule,
    createSessionModule(container),
    terminalModule,
  );
  return container;
}
