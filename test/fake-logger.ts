import { mock } from "node:test";
import type { ILogger } from "../src/common/types.ts";

export function fakeLogger() {
  return {
    info: mock.fn<ILogger["info"]>(),
    error: mock.fn<ILogger["error"]>(),
  } satisfies ILogger;
}
