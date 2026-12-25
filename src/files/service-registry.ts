import { ContainerModule } from "inversify";
import { IHostService } from "../common/types.ts";
import { IAppConnection } from "../connection/types.ts";
import { FileService } from "./file-service.ts";

export const filesModule = new ContainerModule(({ bind }) => {
  bind<IHostService>(IHostService).toResolvedValue(
    (app: IAppConnection) => new FileService(app),
    [IAppConnection],
  );
});
