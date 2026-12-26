import { ContainerModule } from "inversify";
import { IFilesHandler } from "../connection/types.ts";
import { FileService } from "./file-service.ts";

export const filesModule = new ContainerModule(({ bind }) => {
  bind<IFilesHandler>(IFilesHandler).toResolvedValue(() => new FileService());
});
