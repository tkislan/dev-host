import { mock } from "node:test";
import type { ILogger } from "../src/common/types.ts";

export function fakeLogger() {
  return {
    debug: mock.fn<ILogger["debug"]>(),
    info: mock.fn<ILogger["info"]>(),
    warn: mock.fn<ILogger["warn"]>(),
    error: mock.fn<ILogger["error"]>(),
  } satisfies ILogger;
}
