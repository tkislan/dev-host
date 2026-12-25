export type LogFields = Record<string, unknown>;

/** The time, the level and the message win over fields of the same name. */
export interface ILogger {
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
}
export const ILogger = Symbol("ILogger");

export interface ILifecycle {
  /** Starts the service's work. The other services may not be active yet. */
  activate(): void;
  /** Ends everything the service started, and finishes only when that has ended. */
  dispose(): void | Promise<void>;
}

/** A service that runs as long as the host does. */
export type IHostService = ILifecycle;
export const IHostService = Symbol("IHostService");
