import type { SessionEntry } from "@earendil-works/pi-coding-agent";

export interface ISessionOptions {
  directory: string;
  prompt: string;
  /** Called once, when the session has ended. */
  onEnded: (session: ISession) => void;
}
export const ISessionOptions = Symbol("ISessionOptions");

/**
 * - `starting`: Pi hasn't accepted the prompt, and may still refuse it.
 * - `running`: Pi has accepted the prompt. Lasts until Pi's runtime is disposed, so also while the session ends.
 * - `ended`: Pi's runtime is disposed.
 */
export type SessionState = "starting" | "running" | "ended";

export interface ISession {
  /** Pi's own ID of the session. */
  readonly id: string;
  readonly prompt: string;
  readonly startedAt: Date;
  readonly state: SessionState;
  /**
   * Call it once. Finishes once Pi has accepted the prompt. Rejects when Pi starts no run, and the session has ended
   * by then.
   */
  start(): Promise<void>;
  /** Once `start()` was called, ends the session in any state, and finishes when it has ended. */
  stop(): Promise<void>;
  /** The current branch, including entries that Pi hasn't stored yet. */
  entries(): SessionEntry[];
}
export const ISession = Symbol("ISession");

export interface ISessionFactory {
  /** Creates a session that hasn't started. It ends by itself, or when the caller stops it. */
  create(options: ISessionOptions): ISession;
}
export const ISessionFactory = Symbol("ISessionFactory");
