import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { JsonLogger, type LogLevel } from "../src/common/json-logger.ts";
import type { ILogger } from "../src/common/types.ts";

const TIME = "2026-12-24T12:00:00.000Z";

await test("writes one line of JSON for each message from the minimum level up", (t) => {
  const output = capture(t, "info", (logger) => {
    logger.debug("a");
    logger.info("b");
    logger.warn("line 1\nline 2 {x} %s", { sessionId: "s-1" });
    logger.error("d");
  });

  assert.equal(
    output,
    `{"time":"${TIME}","level":"info","message":"b"}\n` +
      `{"time":"${TIME}","level":"warn","message":"line 1\\nline 2 {x} %s","sessionId":"s-1"}\n` +
      `{"time":"${TIME}","level":"error","message":"d"}\n`,
  );
});

await test("keeps the time, level and message, and what an error in a field says", (t) => {
  const cause = new Error("no such file");
  const error = new Error("can't start", { cause });

  const output = capture(t, "info", (logger) => {
    logger.info("a", { time: "x", level: "x", message: "x", failure: error });
  });

  assert.deepEqual(JSON.parse(output), {
    time: TIME,
    level: "info",
    message: "a",
    failure: {
      name: "Error",
      message: "can't start",
      stack: error.stack,
      cause: { name: "Error", message: "no such file", stack: cause.stack },
    },
  });
});

await test("still writes the message when a field can't be written as JSON", (t) => {
  const circular: Record<string, unknown> = {};
  circular.self = circular;

  const output = capture(t, "info", (logger) => logger.info("a", { circular }));

  assert.equal(output, `{"time":"${TIME}","level":"info","message":"a"}\n`);
});

/** Synchronous, because the test runner reports through the same stdout. */
function capture(t: TestContext, minimum: LogLevel, log: (logger: ILogger) => void): string {
  t.mock.method(Date.prototype, "toISOString", () => TIME);
  const write = t.mock.method(process.stdout, "write", () => true);
  log(new JsonLogger(minimum));
  write.mock.restore();
  return write.mock.calls.map((call) => call.arguments[0]).join("");
}
