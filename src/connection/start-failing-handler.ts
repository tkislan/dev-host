import { JsonLogger } from "../common/json-logger.ts";
import { startServices } from "../common/start-services.ts";
import { createConnectionContainer } from "./connection-test-container.ts";
import { fakeFilesHandler } from "./fake-files-handler.ts";
import { fakeGitHandler } from "./fake-git-handler.ts";
import { fakeGitHubHandler } from "./fake-github-handler.ts";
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
  fakeGitHandler(),
  fakeGitHubHandler(),
);
startServices(container);
