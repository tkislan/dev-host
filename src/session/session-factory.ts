import { Container, type ContainerModule } from "inversify";
import { ISession, ISessionOptions, type ISessionFactory } from "./types.ts";

export class SessionFactory implements ISessionFactory {
  private readonly host: Container;
  private readonly modules: readonly ContainerModule[];

  constructor(host: Container, modules: readonly ContainerModule[]) {
    this.host = host;
    this.modules = modules;
  }

  create(options: ISessionOptions): ISession {
    // Against Inversify's docs, a child container doesn't inherit `defaultScope`.
    const container = new Container({ parent: this.host, defaultScope: "Singleton" });
    container.bind<ISessionOptions>(ISessionOptions).toConstantValue(options);
    container.load(...this.modules);
    return container.get<ISession>(ISession);
  }
}
