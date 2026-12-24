import type { Container } from "inversify";
import type { ILifecycle } from "./types.ts";

export interface IRunningServices {
  /** Finishes when every service has ended. */
  dispose(): Promise<void>;
}

/** Activates the services found under `identifier`. The caller disposes them. */
export function startServices(container: Container, identifier: symbol): IRunningServices {
  const services = container.getAll<ILifecycle>(identifier);
  for (const service of services) {
    service.activate();
  }
  return {
    async dispose() {
      await Promise.all(services.map(async (service) => service.dispose()));
    },
  };
}
