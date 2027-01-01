import { ContainerModule } from "inversify";
import { IHostService, ILogger } from "../common/types.ts";
import { IConfig } from "../config/config.ts";
import { AppConnection } from "./app-connection.ts";
import {
  IAppConnection,
  IConnectionOptions,
  IFilesHandler,
  IGitHandler,
  IGitHubHandler,
  ISessionsHandler,
} from "./types.ts";

export const connectionModule = new ContainerModule(({ bind }) => {
  bind<IAppConnection>(IAppConnection).toResolvedValue(
    (
      config: IConfig,
      options: IConnectionOptions,
      logger: ILogger,
      files: IFilesHandler,
      sessions: ISessionsHandler,
      git: IGitHandler,
      github: IGitHubHandler,
    ) => new AppConnection(config, options, logger, files, sessions, git, github),
    [
      IConfig,
      IConnectionOptions,
      ILogger,
      IFilesHandler,
      ISessionsHandler,
      IGitHandler,
      IGitHubHandler,
    ],
  );
  bind<IHostService>(IHostService).toService(IAppConnection);
});
