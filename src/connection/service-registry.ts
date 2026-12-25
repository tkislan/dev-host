import { ContainerModule } from "inversify";
import { IHostService, ILogger } from "../common/types.ts";
import { AppConnection } from "./app-connection.ts";
import { IAppConnection, IConnectionOptions } from "./types.ts";

export const connectionModule = new ContainerModule(({ bind }) => {
  bind<IAppConnection>(IAppConnection).toResolvedValue(
    (options: IConnectionOptions, logger: ILogger) => new AppConnection(options, logger),
    [IConnectionOptions, ILogger],
  );
  bind<IHostService>(IHostService).toService(IAppConnection);
});
