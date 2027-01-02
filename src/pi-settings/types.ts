import type { SettingsManager } from "@earendil-works/pi-coding-agent";

/** Some of Pi's settings, in the shape of its `settings.json`. */
export type SettingsValues = Record<string, unknown>;

/**
 * Pi's settings on this machine: those of the user's own `settings.json`, and a profile that is laid over them. The
 * profile is only in memory, and empty until it is set.
 */
export interface IPiSettings {
  /** What the user's own `settings.json` on this machine sets. Throws when Pi can't read the file. */
  readMachineSettings(): SettingsValues;
  /**
   * Merges the changes into the user's `settings.json`. `null` removes a setting. Throws, and changes nothing, when a
   * value is invalid or Pi can't read the file.
   */
  changeMachineSettings(changes: SettingsValues): void;
  /**
   * Replaces the whole profile. Throws, and keeps the previous one, when a value is invalid. A list in it, such as
   * `extensions`, takes the place of the machine's list, except `+name` and `-name` in `defaultTools`, which change it.
   * An empty `defaultTools` doesn't empty the machine's list: `["read", "-read"]` does.
   */
  setProfile(profile: SettingsValues): void;
  /**
   * The settings for a session in the folder: the machine's own, with the profile over them, and those of a trusted
   * folder over both. Throws when Pi can't read one of the files. The result is a snapshot: later changes don't reach
   * it, and what is set on it isn't written to the files.
   */
  createManager(directory: string, projectTrusted: boolean): SettingsManager;
}
export const IPiSettings = Symbol("IPiSettings");
