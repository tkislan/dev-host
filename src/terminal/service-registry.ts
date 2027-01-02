import { ContainerModule } from "inversify";
import { IHostService, ILogger } from "../common/types.ts";
import { IAppConnection } from "../connection/types.ts";
import { Terminals } from "./terminals.ts";

export const terminalModule = new ContainerModule(({ bind }) => {
  bind<IHostService>(IHostService).toResolvedValue(
    (app: IAppConnection, logger: ILogger) => new Terminals(process.cwd(), app, logger),
    [IAppConnection, ILogger],
  );
});
