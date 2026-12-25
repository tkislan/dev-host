import { ContainerModule } from "inversify";
import { IHostService, ILogger } from "../common/types.ts";
import { IAppConnection } from "../connection/types.ts";
import { GitStatusReporter } from "./git-status-reporter.ts";
import { IGitStatusOptions } from "./types.ts";

export const gitModule = new ContainerModule(({ bind }) => {
  bind<IHostService>(IHostService).toResolvedValue(
    (options: IGitStatusOptions, app: IAppConnection, logger: ILogger) =>
      new GitStatusReporter(options, app, logger),
    [IGitStatusOptions, IAppConnection, ILogger],
  );
});
