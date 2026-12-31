import { Container } from "inversify";
import { ILogger } from "../common/types.ts";
import { fakeConfig } from "../config/fake-config.ts";
import { IConfig } from "../config/config.ts";
import { connectionModule } from "./service-registry.ts";
import {
  IConnectionOptions,
  IFilesHandler,
  IGitHandler,
  IGitHubHandler,
  ISessionsHandler,
} from "./types.ts";

export const REGISTRATION = { name: "build-box", hostname: "ip-10-0-0-1" };

export function createConnectionContainer(
  url: string,
  logger: ILogger,
  registrationTimeoutMs: number,
  files: IFilesHandler,
  sessions: ISessionsHandler,
  git: IGitHandler,
  github: IGitHubHandler,
): Container {
  const container = new Container({ defaultScope: "Singleton" });
  container.bind<ILogger>(ILogger).toConstantValue(logger);
  container.bind<IFilesHandler>(IFilesHandler).toConstantValue(files);
  container.bind<ISessionsHandler>(ISessionsHandler).toConstantValue(sessions);
  container.bind<IGitHandler>(IGitHandler).toConstantValue(git);
  container.bind<IGitHubHandler>(IGitHubHandler).toConstantValue(github);
  container.bind<IConfig>(IConfig).toConstantValue(
    fakeConfig({
      missionControl: { url: new URL(url), apiKey: "key-1" },
      host: { name: REGISTRATION.name },
    }),
  );
  container.bind<IConnectionOptions>(IConnectionOptions).toConstantValue({
    hostname: REGISTRATION.hostname,
    registrationTimeoutMs,
    retryDelayMs: 10,
  });
  container.load(connectionModule);
  return container;
}
