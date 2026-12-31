import type { IConfig } from "./config.ts";

export type ConfigOverrides = {
  readonly [Section in keyof IConfig]?: Partial<IConfig[Section]>;
};

export function fakeConfig(overrides: ConfigOverrides = {}): IConfig {
  return {
    missionControl: {
      url: new URL("ws://localhost:3000"),
      apiKey: "key-1",
      ...overrides.missionControl,
    },
    host: { name: "build-box", logLevel: "info", promptWaitLimitMs: 50_000, ...overrides.host },
    pi: { sessionDirectory: undefined, ...overrides.pi },
  };
}
