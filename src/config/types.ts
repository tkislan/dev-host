import type { LogLevel } from "../common/json-logger.ts";

export interface IConfig {
  readonly missionControl: {
    readonly url: URL;
    readonly apiKey: string;
  };
  readonly host: {
    readonly name: string;
    readonly logLevel: LogLevel;
  };
  readonly pi: {
    /** `undefined` stands for Pi's default folder. */
    readonly sessionDirectory: string | undefined;
  };
}
export const IConfig = Symbol("IConfig");
