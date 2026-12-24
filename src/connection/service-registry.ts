import { ContainerModule } from "inversify";
import { IHostService, ILogger } from "../common/types.ts";
import { IGitStatusWatcher } from "../git/types.ts";
import { AppConnection } from "./app-connection.ts";
import { IConnectionOptions } from "./types.ts";

export const connectionModule = new ContainerModule(({ bind }) => {
  bind<IHostService>(IHostService).toResolvedValue(
    (options: IConnectionOptions, gitStatus: IGitStatusWatcher, logger: ILogger) =>
      new AppConnection(options, gitStatus, logger),
    [IConnectionOptions, IGitStatusWatcher, ILogger],
  );
});
