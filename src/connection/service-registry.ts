import { ContainerModule } from "inversify";
import { IHostService, ILogger } from "../common/types.ts";
import { AppConnection } from "./app-connection.ts";
import { IAppConnection, IConnectionOptions, IFilesHandler, ISessionsHandler } from "./types.ts";

export const connectionModule = new ContainerModule(({ bind }) => {
  bind<IAppConnection>(IAppConnection).toResolvedValue(
    (
      options: IConnectionOptions,
      logger: ILogger,
      files: IFilesHandler,
      sessions: ISessionsHandler,
    ) => new AppConnection(options, logger, files, sessions),
    [IConnectionOptions, ILogger, IFilesHandler, ISessionsHandler],
  );
  bind<IHostService>(IHostService).toService(IAppConnection);
});
