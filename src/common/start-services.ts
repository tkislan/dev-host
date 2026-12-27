import type { Container } from "inversify";
import { IHostService, ILogger } from "./types.ts";

export interface IRunningServices {
  /** Finishes when every service has ended. */
  dispose(): Promise<void>;
}

/** Activates the host's services. The caller disposes them. If one fails to start, the host exits. */
export function startServices(container: Container): IRunningServices {
  try {
    const services = container.getAll<IHostService>(IHostService);
    for (const service of services) {
      service.activate();
    }
    return {
      async dispose() {
        await Promise.all(services.map(async (service) => service.dispose()));
      },
    };
  } catch (error) {
    container.get<ILogger>(ILogger).error("A service failed to start", { error });
    process.exit(1);
  }
}
