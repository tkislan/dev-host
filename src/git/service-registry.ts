import { ContainerModule } from "inversify";
import { IHostService, ILogger } from "../common/types.ts";
import { GitStatusWatcher } from "./git-status-watcher.ts";
import { IGitStatusOptions, IGitStatusWatcher } from "./types.ts";

export const gitModule = new ContainerModule(({ bind }) => {
  bind<IGitStatusWatcher>(IGitStatusWatcher).toResolvedValue(
    (options: IGitStatusOptions, logger: ILogger) => new GitStatusWatcher(options, logger),
    [IGitStatusOptions, ILogger],
  );
  bind<IHostService>(IHostService).toService(IGitStatusWatcher);
});
