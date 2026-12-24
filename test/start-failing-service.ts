import { Container } from "inversify";
import { JsonLogger } from "../src/common/json-logger.ts";
import { startServices } from "../src/common/start-services.ts";
import { IHostService, ILogger } from "../src/common/types.ts";

const container = new Container({ defaultScope: "Singleton" });
container.bind<ILogger>(ILogger).toConstantValue(new JsonLogger("info", process.stdout));
container.bind<IHostService>(IHostService).toConstantValue({
  activate() {
    setInterval(() => {}, 1_000);
  },
  dispose() {},
});
container.bind<IHostService>(IHostService).toResolvedValue(() => {
  if (process.argv[2] === "create") {
    throw new Error("The service is broken");
  }
  return {
    activate() {
      throw new Error("The service is broken");
    },
    dispose() {},
  };
});

try {
  startServices(container, IHostService);
} catch (error) {
  process.stdout.write(`The caller goes on after ${String(error)}\n`);
}
