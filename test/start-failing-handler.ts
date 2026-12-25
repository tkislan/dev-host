import { JsonLogger } from "../src/common/json-logger.ts";
import { startServices } from "../src/common/start-services.ts";
import { IHostService } from "../src/common/types.ts";
import { IAppConnection } from "../src/connection/types.ts";
import { createConnectionContainer } from "./connection-container.ts";

const container = createConnectionContainer(
  process.argv[2] ?? "",
  new JsonLogger("info", process.stdout),
  { registrationTimeoutMs: 5_000, contentTimeoutMs: 5_000 },
);
container.get<IAppConnection>(IAppConnection).handle("deleteFile", async () => {
  throw new Error("The handler is broken");
});
startServices(container, IHostService);
