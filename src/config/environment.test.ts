import assert from "node:assert/strict";
import { test } from "node:test";
import { Type } from "typebox";
import { boolean, decodeEnvironment, integer, nonEmptyString, number, url } from "./environment.ts";

await test("decodes each type of value", () => {
  const schema = Type.Object({
    TEXT: nonEmptyString(),
    ON: boolean(),
    ONE: boolean(),
    OFF: boolean(),
    ZERO: boolean(),
    RATIO: number({ min: -0.5, max: 2 }),
    COUNT: integer({ min: 1, max: 3 }),
    ADDRESS: url(),
    MISSING: Type.Optional(integer()),
  });

  const decoded = decodeEnvironment(schema, {
    TEXT: " text ",
    ON: "true",
    ONE: "1",
    OFF: "false",
    ZERO: "0",
    RATIO: "-0.5",
    COUNT: "3",
    ADDRESS: "https://app.example/path",
  });

  assert.deepEqual(decoded, {
    TEXT: " text ",
    ON: true,
    ONE: true,
    OFF: false,
    ZERO: false,
    RATIO: -0.5,
    COUNT: 3,
    ADDRESS: new URL("https://app.example/path"),
  });
});

await test("says what is wrong with a value, without quoting it", () => {
  const cases = [
    { type: nonEmptyString(), value: " ", message: "VALUE must not be blank" },
    { type: boolean(), value: "yes", message: "VALUE must be one of true, false, 1, 0" },
    { type: number(), value: "", message: "VALUE must not be blank" },
    { type: number(), value: "1x", message: "VALUE must be a number" },
    { type: number(), value: "Infinity", message: "VALUE must be a number" },
    { type: number({ min: 1.5 }), value: "1.4", message: "VALUE must be at least 1.5" },
    { type: integer({ max: 3 }), value: "4", message: "VALUE must be at most 3" },
    { type: integer(), value: "1.5", message: "VALUE must be an integer" },
    { type: integer(), value: "9007199254740993", message: "VALUE must be an integer" },
    { type: url(), value: "app.example", message: "VALUE must be a URL" },
  ];

  for (const { type, value, message } of cases) {
    assert.throws(() => decodeEnvironment(Type.Object({ VALUE: type }), { VALUE: value }), {
      message,
    });
  }
});

await test("names only one of several missing or invalid variables", () => {
  const schema = Type.Object({ FIRST: integer(), SECOND: nonEmptyString() });

  assert.throws(() => decodeEnvironment(schema, {}), { message: "FIRST must be set" });
  assert.throws(() => decodeEnvironment(schema, { FIRST: "1.5", SECOND: "" }), {
    message: "FIRST must be an integer",
  });
});

await test("leaves process.env as it was", (t) => {
  process.env.DEV_HOST_TEST_FLAG = "1";
  process.env.DEV_HOST_TEST_OTHER = "other";
  t.after(() => {
    delete process.env.DEV_HOST_TEST_FLAG;
    delete process.env.DEV_HOST_TEST_OTHER;
  });

  const decoded = decodeEnvironment(Type.Object({ DEV_HOST_TEST_FLAG: boolean() }), process.env);

  const { DEV_HOST_TEST_FLAG: flag, DEV_HOST_TEST_OTHER: other } = process.env;
  assert.deepEqual({ flag, other }, { flag: "1", other: "other" });
  assert.deepEqual(decoded, { DEV_HOST_TEST_FLAG: true });
});
