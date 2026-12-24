import type { Registration } from "../protocol/host-notification.schema.d.ts";

export interface IConnectionOptions {
  url: URL;
  apiKey: string;
  registration: Registration;
  /** How long the server has to confirm the registration, from the start of a connection attempt. */
  registrationTimeoutMs: number;
  retryDelayMs: number;
}
export const IConnectionOptions = Symbol("IConnectionOptions");
