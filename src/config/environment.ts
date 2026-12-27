import { Type, type StaticDecode, type TObject } from "typebox";
import type { TLocalizedValidationError } from "typebox/error";
import { Value } from "typebox/value";

interface Limits {
  min?: number;
  max?: number;
}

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

/** Throws an error that names one missing or invalid variable, and never quotes its value. */
export function decodeEnvironment<Schema extends TObject>(
  schema: Schema,
  environment: NodeJS.ProcessEnv,
): StaticDecode<Schema> {
  // Given `process.env` itself, `Value.Decode` deletes every variable from it that the schema doesn't name.
  const copy = { ...environment };
  const [error] = Value.Errors(schema, copy);
  if (error !== undefined) {
    throw new Error(describeError(error));
  }
  return Value.Decode(schema, copy);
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
  const variable = error.instancePath.slice(1);
  switch (error.keyword) {
    case "required":
      return `${error.params.requiredProperties[0]} must be set`;
    case "enum":
      return `${variable} must be one of ${error.params.allowedValues.join(", ")}`;
    default:
      return `${variable} ${error.message}`;
  }
}
