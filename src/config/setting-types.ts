import { Type, type StaticDecode, type TObject } from "typebox";
import type { TLocalizedValidationError } from "typebox/error";
import { Value } from "typebox/value";

interface Limits {
  min?: number;
  max?: number;
}

type PerSetting<Config, Text> = {
  [Section in keyof Config]: Record<keyof Config[Section], Text>;
};

export function nonEmptyString() {
  return Type.Refine(
    Type.String(),
    (value) => value.trim() !== "",
    () => "must not be blank",
  );
}

export function boolean() {
  return Type.Decode(
    Type.Enum(["true", "false", "1", "0"]),
    (value) => value === "true" || value === "1",
  );
}

export function number(limits: Limits = {}) {
  return Type.Decode(numeric(limits), Number);
}

export function integer(limits: Limits = {}) {
  const type = Type.Refine(
    numeric(limits),
    (value) => Number.isSafeInteger(Number(value)),
    () => "must be an integer",
  );
  return Type.Decode(type, Number);
}

export function url() {
  const type = Type.Refine(
    nonEmptyString(),
    (value) => URL.canParse(value),
    () => "must be a URL",
  );
  return Type.Decode(type, (value) => new URL(value));
}

/**
 * Turns the text of each setting into its type in `schema`. Throws an error that names one missing or invalid setting as
 * `names` does, and never quotes its value.
 */
export function decodeSettings<Schema extends TObject<Record<string, TObject>>>(
  schema: Schema,
  settings: PerSetting<StaticDecode<Schema>, string | undefined>,
  names: PerSetting<StaticDecode<Schema>, string>,
): StaticDecode<Schema> {
  const [error] = Value.Errors(schema, settings);
  if (error !== undefined) {
    const name = String(Value.Pointer.Get(names, error.instancePath));
    const isMissing = Value.Pointer.Get(settings, error.instancePath) === undefined;
    throw new Error(`${name} ${isMissing ? "must be set" : describeError(error)}`);
  }
  return Value.Decode(schema, settings);
}

function numeric({ min = -Infinity, max = Infinity }: Limits) {
  const finite = Type.Refine(
    nonEmptyString(),
    (value) => Number.isFinite(Number(value)),
    () => "must be a number",
  );
  const fromMin = Type.Refine(
    finite,
    (value) => Number(value) >= min,
    () => `must be at least ${min}`,
  );
  return Type.Refine(
    fromMin,
    (value) => Number(value) <= max,
    () => `must be at most ${max}`,
  );
}

function describeError(error: TLocalizedValidationError): string {
  return error.keyword === "enum"
    ? `must be one of ${error.params.allowedValues.join(", ")}`
    : error.message;
}
