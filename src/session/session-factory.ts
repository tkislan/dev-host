import { Container, type ContainerModule } from "inversify";
import { startServices } from "../common/start-services.ts";
import { ISessionOptions, ISessionService, type ISession, type ISessionFactory } from "./types.ts";

export class SessionFactory implements ISessionFactory {
  private readonly host: Container;
  private readonly modules: readonly ContainerModule[];

  constructor(host: Container, modules: readonly ContainerModule[]) {
    this.host = host;
    this.modules = modules;
  }

  create(directory: string): ISession {
    // Against Inversify's docs, a child container doesn't inherit `defaultScope`.
    const container = new Container({ parent: this.host, defaultScope: "Singleton" });
    container.bind<ISessionOptions>(ISessionOptions).toConstantValue({ directory });
    container.load(...this.modules);
    return startServices(container, ISessionService);
  }
}
