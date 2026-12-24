import { Container, type ContainerModule } from "inversify";
import { startServices, type IRunningServices } from "../common/start-services.ts";
import { IAppChannel, IRegisteredService, type IRegisteredServicesFactory } from "./types.ts";

export class RegisteredServicesFactory implements IRegisteredServicesFactory {
  readonly #host: Container;
  readonly #modules: readonly ContainerModule[];

  constructor(host: Container, modules: readonly ContainerModule[]) {
    this.#host = host;
    this.#modules = modules;
  }

  create(app: IAppChannel): IRunningServices {
    const container = new Container({ parent: this.#host, defaultScope: "Singleton" });
    container.bind<IAppChannel>(IAppChannel).toConstantValue(app);
    container.load(...this.#modules);
    return startServices(container, IRegisteredService);
  }
}
