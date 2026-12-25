export interface IGitStatusOptions {
  /** The host follows the checkout at or above this folder. */
  directory: string;
}
export const IGitStatusOptions = Symbol("IGitStatusOptions");
