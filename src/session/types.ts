import type { ILifecycle } from "../common/types.ts";

export interface ISessionOptions {
  directory: string;
}
export const ISessionOptions = Symbol("ISessionOptions");

/** Belongs to one session. Under `IHostService`, a session without services would get the host's and end them. */
export type ISessionService = ILifecycle;
export const ISessionService = Symbol("ISessionService");

export interface ISession {
  /** Ends the services that `create` started. */
  dispose(): Promise<void>;
}

export interface ISessionFactory {
  /** Starts the services of a new session. The caller owns the session and disposes it. */
  create(directory: string): ISession;
}
export const ISessionFactory = Symbol("ISessionFactory");
