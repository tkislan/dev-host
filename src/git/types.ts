import type { EventEmitter } from "node:events";
import type { GitStatus } from "../protocol/host-notification.schema.d.ts";

export interface IGitStatusOptions {
  /** The host follows the checkout at or above this folder. */
  directory: string;
}
export const IGitStatusOptions = Symbol("IGitStatusOptions");

export interface IGitStatusWatcher {
  /** Emits `change` with each new status. */
  readonly events: EventEmitter<{ change: [GitStatus | null] }>;
  /**
   * Reads the status now. What it finds isn't emitted as `change` afterwards. The status is `null` before `activate()`,
   * outside a repository, and while the repository can't be read. Never throws.
   */
  read(): GitStatus | null;
}
export const IGitStatusWatcher = Symbol("IGitStatusWatcher");
