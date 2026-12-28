import assert from "node:assert/strict";
import { test } from "node:test";
import { Type } from "typebox";
import { boolean, decodeSettings, integer, nonEmptyString, number, url } from "./setting-types.ts";

await test("decodes each type of value", () => {
  const cases = [
    { type: nonEmptyString(), value: " text ", decoded: " text " },
    { type: boolean(), value: "true", decoded: true },
    { type: boolean(), value: "1", decoded: true },
    { type: boolean(), value: "false", decoded: false },
    { type: boolean(), value: "0", decoded: false },
    { type: number({ max: -0.5 }), value: "-0.5", decoded: -0.5 },
    { type: integer({ min: 3 }), value: "3", decoded: 3 },
    { type: url(), value: "https://app.example/a", decoded: new URL("https://app.example/a") },
    { type: Type.Optional(integer()), value: undefined, decoded: undefined },
  ];

  for (const { type, value, decoded } of cases) {
    const schema = Type.Object({ app: Type.Object({ value: type }) });
    const names = { app: { value: "APP_VALUE" } };
    assert.deepEqual(decodeSettings(schema, { app: { value } }, names).app.value, decoded);
  }
});

await test("says what is wrong with a value, without quoting it", () => {
  const cases = [
    { type: nonEmptyString(), value: " ", message: "APP_VALUE must not be blank" },
    { type: boolean(), value: "yes", message: "APP_VALUE must be one of true, false, 1, 0" },
    { type: number(), value: "", message: "APP_VALUE must not be blank" },
    { type: number(), value: "1x", message: "APP_VALUE must be a number" },
    { type: number(), value: "Infinity", message: "APP_VALUE must be a number" },
    { type: number({ min: 1.5 }), value: "1.4", message: "APP_VALUE must be at least 1.5" },
    { type: integer({ max: 3 }), value: "4", message: "APP_VALUE must be at most 3" },
    { type: integer(), value: "1.5", message: "APP_VALUE must be an integer" },
    { type: integer(), value: "9007199254740993", message: "APP_VALUE must be an integer" },
    { type: url(), value: "app.example", message: "APP_VALUE must be a URL" },
  ];

  for (const { type, value, message } of cases) {
    const schema = Type.Object({ app: Type.Object({ value: type }) });
    const names = { app: { value: "APP_VALUE" } };
    assert.throws(() => decodeSettings(schema, { app: { value } }, names), { message });
  }
});

await test("names only one of several missing or invalid settings", () => {
  const schema = Type.Object({ app: Type.Object({ port: integer(), secure: boolean() }) });
  const names = { app: { port: "APP_PORT", secure: "APP_SECURE" } };

  assert.throws(() => decodeSettings(schema, { app: { port: undefined, secure: "yes" } }, names), {
    message: "APP_PORT must be set",
  });
  assert.throws(() => decodeSettings(schema, { app: { port: "1", secure: undefined } }, names), {
    message: "APP_SECURE must be set",
  });
});
