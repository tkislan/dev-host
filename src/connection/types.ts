import type { EventEmitter } from "node:events";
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

export interface IAppConnection {
  /** Emits `registered` each time the app confirms a registration, so also after every reconnect. */
  readonly events: EventEmitter<{ registered: [] }>;
  /** Drops the message unless the host is registered. */
  send(message: HostNotification): void;
}
export const IAppConnection = Symbol("IAppConnection");
