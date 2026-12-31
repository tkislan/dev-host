import type { SessionEntry } from "@earendil-works/pi-coding-agent";

export interface ISessionOptions {
  directory: string;
  prompt: string;
  /** The file of the stored session to continue. Without it, the session is a new one. */
  storedPath?: string;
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
   * Call it once. Finishes once Pi has accepted the prompt. Rejects when Pi doesn't take it, and the session has ended
   * by then.
   */
  start(): Promise<void>;
  /**
   * Call it after `start()`. Finishes with `true` once Pi has taken the prompt into the active run, and with `false`
   * once the session has ended without it, or `timeout` aborted first. Rejects when Pi doesn't take the prompt.
   */
  send(prompt: string, timeout: AbortSignal): Promise<boolean>;
  /** Once `start()` was called, ends the session in any state, and finishes when it has ended. */
  stop(): Promise<void>;
  /** The current branch, including entries that Pi hasn't stored yet. */
  entries(): SessionEntry[];
  /** The prompts that wait until the agent has finished, the next one first. */
  queued(): string[];
}
export const ISession = Symbol("ISession");

export interface ISessionFactory {
  /** Creates a session that hasn't started. It ends by itself, or when the caller stops it. */
  create(options: ISessionOptions): ISession;
}
export const ISessionFactory = Symbol("ISessionFactory");
