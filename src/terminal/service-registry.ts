import { ContainerModule } from "inversify";
import { IHostService } from "../common/types.ts";
import { IAppConnection } from "../connection/types.ts";
import { Terminals } from "./terminals.ts";

export const terminalModule = new ContainerModule(({ bind }) => {
  bind<IHostService>(IHostService).toResolvedValue(
    (app: IAppConnection) => new Terminals(process.cwd(), app),
    [IAppConnection],
  );
});
