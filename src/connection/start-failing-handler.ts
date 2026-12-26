import { JsonLogger } from "../common/json-logger.ts";
import { startServices } from "../common/start-services.ts";
import { IHostService } from "../common/types.ts";
import { createConnectionContainer } from "./connection-test-container.ts";
import { fakeFilesHandler } from "./fake-files-handler.ts";
import { fakeSessionsHandler } from "./fake-sessions-handler.ts";

const container = createConnectionContainer(
  process.argv[2] ?? "",
  new JsonLogger("info", process.stdout),
  5_000,
  fakeFilesHandler({
    deleteFile: async () => {
      throw new Error("The handler is broken");
    },
  }),
  fakeSessionsHandler(),
);
startServices(container, IHostService);
