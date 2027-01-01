import { ContainerModule } from "inversify";
import { IHostService, ILogger } from "../common/types.ts";
import { IGitHubHandler } from "../connection/types.ts";
import { GitHubService } from "./github-service.ts";

export const githubModule = new ContainerModule(({ bind }) => {
  bind<IGitHubHandler>(IGitHubHandler).toResolvedValue(
    (logger: ILogger) => new GitHubService(logger),
    [ILogger],
  );
  bind<IHostService>(IHostService).toService(IGitHubHandler);
});
