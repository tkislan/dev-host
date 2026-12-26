import { Container } from "inversify";
import { ILogger } from "../src/common/types.ts";
import { connectionModule } from "../src/connection/service-registry.ts";
import { IConnectionOptions, IFilesHandler, ISessionsHandler } from "../src/connection/types.ts";

export const REGISTRATION = { name: "build-box", hostname: "ip-10-0-0-1" };

export function createConnectionContainer(
  url: string,
  logger: ILogger,
  registrationTimeoutMs: number,
  files: IFilesHandler,
  sessions: ISessionsHandler,
): Container {
  const container = new Container({ defaultScope: "Singleton" });
  container.bind<ILogger>(ILogger).toConstantValue(logger);
  container.bind<IFilesHandler>(IFilesHandler).toConstantValue(files);
  container.bind<ISessionsHandler>(ISessionsHandler).toConstantValue(sessions);
  container.bind<IConnectionOptions>(IConnectionOptions).toConstantValue({
    url: new URL(url),
    apiKey: "key-1",
    registration: REGISTRATION,
    registrationTimeoutMs,
    retryDelayMs: 10,
  });
  container.load(connectionModule);
  return container;
}
