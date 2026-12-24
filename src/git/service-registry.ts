import { ContainerModule } from "inversify";
import { ILogger } from "../common/types.ts";
import { IAppChannel, IRegisteredService } from "../connection/types.ts";
import { GitStatusReporter } from "./git-status-reporter.ts";
import { IGitStatusOptions } from "./types.ts";

export const gitModule = new ContainerModule(({ bind }) => {
  bind<IRegisteredService>(IRegisteredService).toResolvedValue(
    (options: IGitStatusOptions, app: IAppChannel, logger: ILogger) =>
      new GitStatusReporter(options, app, logger),
    [IGitStatusOptions, IAppChannel, ILogger],
  );
});
