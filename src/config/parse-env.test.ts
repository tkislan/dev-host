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
  const cases = [
    { parse: () => parseStringEnv("APP_VALUE"), text: " text ", value: " text " },
    { parse: () => parseBooleanEnv("APP_VALUE"), text: "true", value: true },
    { parse: () => parseBooleanEnv("APP_VALUE"), text: "1", value: true },
    { parse: () => parseBooleanEnv("APP_VALUE"), text: "false", value: false },
    { parse: () => parseBooleanEnv("APP_VALUE"), text: "0", value: false },
    { parse: () => parseNumberEnv("APP_VALUE"), text: "-0.5", value: -0.5 },
    { parse: () => parseIntegerEnv("APP_VALUE"), text: "-3", value: -3 },
    { parse: () => parseEnumEnv("APP_VALUE", ["red", "blue"]), text: "blue", value: "blue" },
  ];

  for (const { parse, text, value } of cases) {
    process.env.APP_VALUE = text;
    assert.equal(parse(), value, `text "${text}"`);
  }
});

await test("names the variable and says what is wrong with it, without quoting its value", () => {
  const cases = [
    { parse: () => parseStringEnv("APP_VALUE"), text: " ", message: "APP_VALUE must not be blank" },
    {
      parse: () => parseBooleanEnv("APP_VALUE"),
      text: "yes",
      message: "APP_VALUE must be one of true, false, 1, 0",
    },
    { parse: () => parseNumberEnv("APP_VALUE"), text: "", message: "APP_VALUE must not be blank" },
    { parse: () => parseNumberEnv("APP_VALUE"), text: "1x", message: "APP_VALUE must be number" },
    {
      parse: () => parseNumberEnv("APP_VALUE"),
      text: "Infinity",
      message: "APP_VALUE must be number",
    },
    {
      parse: () => parseNumberEnv("APP_VALUE", { minimum: 1 }),
      text: "0.9",
      message: "APP_VALUE must be >= 1",
    },
    {
      parse: () => parseIntegerEnv("APP_VALUE"),
      text: "1.5",
      message: "APP_VALUE must be integer",
    },
    {
      parse: () => parseIntegerEnv("APP_VALUE", { maximum: 3 }),
      text: "4",
      message: "APP_VALUE must be <= 3",
    },
    {
      parse: () => parseEnumEnv("APP_VALUE", ["red", "blue"]),
      text: "green",
      message: "APP_VALUE must be one of red, blue",
    },
  ];

  for (const { parse, text, message } of cases) {
    process.env.APP_VALUE = text;
    assert.throws(parse, { message }, `text "${text}"`);
  }
});

await test("uses the default only for a variable that isn't set, and requires one without a default", () => {
  delete process.env.APP_VALUE;
  assert.equal(parseIntegerEnv("APP_VALUE", { minimum: 1, default: 0 }), 0);
  assert.equal(parseStringEnv("APP_VALUE", { default: undefined }), undefined);
  assert.throws(() => parseStringEnv("APP_VALUE"), { message: "APP_VALUE must be set" });

  process.env.APP_VALUE = "";
  assert.throws(() => parseStringEnv("APP_VALUE", { default: "text" }), {
    message: "APP_VALUE must not be blank",
  });
});
