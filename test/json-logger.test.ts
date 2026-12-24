import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { JsonLogger, type ILogOutput, type LogLevel } from "../src/common/json-logger.ts";
import type { ILogger } from "../src/common/types.ts";

const TIME = "TIME";
const ISO_TIME_REGEX = /^\{"time":"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z"/;

await test("writes one line of JSON for each message from the minimum level up", () => {
  const output = capture("info", (logger) => {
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

await test("keeps the time, level and message, and what an error in a field says", () => {
  const cause = new Error("no such file");
  const error = new Error("can't start", { cause });

  const output = capture("info", (logger) => {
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

await test("still writes the message when a field can't be written as JSON", () => {
  const circular: Record<string, unknown> = {};
  circular.self = circular;

  const output = capture("info", (logger) => logger.info("a", { circular }));

  assert.equal(output, `{"time":"${TIME}","level":"info","message":"a"}\n`);
});

await test("drops lines while more than a million characters wait to be written, and then logs how many", () => {
  const output = capture("error", (logger, target) => {
    target.writableLength = 1_000_000;
    logger.error("a");
    target.writableLength = 1_000_001;
    logger.error("b");
    logger.info("c");
    logger.error("d");
    target.writableLength = 0;
    logger.error("e");
    logger.error("f");
  });

  assert.equal(
    output,
    `{"time":"${TIME}","level":"error","message":"a"}\n` +
      `{"time":"${TIME}","level":"error","message":"Dropped log lines that nobody was reading","dropped":2}\n` +
      `{"time":"${TIME}","level":"error","message":"e"}\n` +
      `{"time":"${TIME}","level":"error","message":"f"}\n`,
  );
});

function capture(
  minimum: LogLevel,
  log: (logger: ILogger, output: { writableLength: number }) => void,
): string {
  const write = mock.fn<ILogOutput["write"]>();
  const output = { write, writableLength: 0 };
  log(new JsonLogger(minimum, output), output);
  return write.mock.calls
    .map((call) => call.arguments[0].replace(ISO_TIME_REGEX, `{"time":"${TIME}"`))
    .join("");
}
