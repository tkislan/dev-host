import { mock } from "node:test";
import type { ILogger } from "../src/common/types.ts";

export function fakeLogger() {
  return {
    debug: mock.fn<ILogger["debug"]>(),
    info: mock.fn<ILogger["info"]>(),
    warn: mock.fn<ILogger["warn"]>(),
    error: mock.fn<ILogger["error"]>((_message, fields) => {
      // `startServices` exits after it logs an error, and the test runner then reports only that the file failed.
      if (fields?.error !== undefined) {
        console.error(fields.error);
      }
    }),
  } satisfies ILogger;
}
