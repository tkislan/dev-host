import { ContainerModule } from "inversify";
import { IHostService, ILogger } from "../common/types.ts";
import { AppConnection } from "./app-connection.ts";
import { IAppConnection, IConnectionOptions, IFilesHandler } from "./types.ts";

export const connectionModule = new ContainerModule(({ bind }) => {
  bind<IAppConnection>(IAppConnection).toResolvedValue(
    (options: IConnectionOptions, logger: ILogger, files: IFilesHandler) =>
      new AppConnection(options, logger, files),
    [IConnectionOptions, ILogger, IFilesHandler],
  );
  bind<IHostService>(IHostService).toService(IAppConnection);
});
