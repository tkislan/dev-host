import assert from "node:assert/strict";
import { test } from "node:test";
import {
  parseBooleanEnv,
  parseEnumEnv,
  parseIntegerEnv,
  parseNumberEnv,
  parseStringEnv,
} from "./parse-env.ts";

await test("parses each type of value", () => {
  assert.equal(parseStringEnv({ A: " text " }, "A"), " text ");
  assert.equal(parseBooleanEnv({ A: "true" }, "A"), true);
  assert.equal(parseBooleanEnv({ A: "1" }, "A"), true);
  assert.equal(parseBooleanEnv({ A: "false" }, "A"), false);
  assert.equal(parseBooleanEnv({ A: "0" }, "A"), false);
  assert.equal(parseNumberEnv({ A: "-0.5" }, "A"), -0.5);
  assert.equal(parseIntegerEnv({ A: "-3" }, "A"), -3);
  assert.equal(parseEnumEnv({ A: "blue" }, "A", ["red", "blue"]), "blue");
});

await test("names the variable and says what is wrong with it, without quoting its value", () => {
  const blank = { message: "A must not be blank" };
  const notBoolean = { message: "A must be one of true, false, 1, 0" };
  const notNumber = { message: "A must be number" };
  const notInteger = { message: "A must be integer" };
  const notColor = { message: "A must be one of red, blue" };

  assert.throws(() => parseStringEnv({ A: " " }, "A"), blank);
  assert.throws(() => parseNumberEnv({ A: "" }, "A"), blank);
  assert.throws(() => parseBooleanEnv({ A: "yes" }, "A"), notBoolean);
  assert.throws(() => parseNumberEnv({ A: "1x" }, "A"), notNumber);
  assert.throws(() => parseNumberEnv({ A: "Infinity" }, "A"), notNumber);
  assert.throws(() => parseIntegerEnv({ A: "1.5" }, "A"), notInteger);
  assert.throws(() => parseEnumEnv({ A: "green" }, "A", ["red", "blue"]), notColor);
});

await test("keeps numbers and integers within their limits", () => {
  const tooLow = { message: "A must be >= 1" };
  const tooHigh = { message: "A must be <= 3" };

  assert.throws(() => parseNumberEnv({ A: "0.9" }, "A", { minimum: 1 }), tooLow);
  assert.throws(() => parseIntegerEnv({ A: "4" }, "A", { maximum: 3 }), tooHigh);
});

await test("uses the default only for a variable that isn't set, and requires one without a default", () => {
  const missing = { message: "A must be set" };
  const blank = { message: "A must not be blank" };

  assert.equal(parseIntegerEnv({}, "A", { minimum: 1, default: 0 }), 0);
  assert.equal(parseStringEnv({}, "A", { default: undefined }), undefined);
  assert.throws(() => parseStringEnv({}, "A"), missing);
  assert.throws(() => parseStringEnv({ A: "" }, "A", { default: "text" }), blank);
});
