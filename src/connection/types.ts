import type { IRunningServices } from "../common/start-services.ts";
import type { ILifecycle } from "../common/types.ts";
import type { HostNotification, Registration } from "../protocol/host-notification.schema.d.ts";

export interface IConnectionOptions {
  url: URL;
  apiKey: string;
  registration: Registration;
  /** How long the server has to confirm the registration, from the start of a connection attempt. */
  registrationTimeoutMs: number;
  retryDelayMs: number;
}
export const IConnectionOptions = Symbol("IConnectionOptions");

/** Reaches the app over one connection, whose registration the app has confirmed. */
export interface IAppChannel {
  send(message: HostNotification): void;
}
export const IAppChannel = Symbol("IAppChannel");

/** Created at a connection's first `registered`, and disposed when that connection ends. */
export type IRegisteredService = ILifecycle;
export const IRegisteredService = Symbol("IRegisteredService");

export interface IRegisteredServicesFactory {
  /** Starts new registered services. The caller disposes them. */
  create(app: IAppChannel): IRunningServices;
}
export const IRegisteredServicesFactory = Symbol("IRegisteredServicesFactory");
