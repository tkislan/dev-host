import { Type, type Static, type TSchema } from "typebox";
import { Value } from "typebox/value";

interface Fallback<Default> {
  default: Default;
}

interface Limits {
  minimum?: number;
  maximum?: number;
}

export function parseStringEnv<Default extends string | undefined = never>(
  environment: NodeJS.ProcessEnv,
  name: string,
  options?: Fallback<Default>,
) {
  return parseEnv(environment, name, (text) => text, options);
}

export function parseBooleanEnv<Default extends boolean | undefined = never>(
  environment: NodeJS.ProcessEnv,
  name: string,
  options?: Fallback<Default>,
) {
  const parse = (text: string) => {
    const value = check(name, Type.Enum(["true", "false", "1", "0"]), text);
    return value === "true" || value === "1";
  };
  return parseEnv(environment, name, parse, options);
}

export function parseNumberEnv<Default extends number | undefined = never>(
  environment: NodeJS.ProcessEnv,
  name: string,
  options?: Limits | (Limits & Fallback<Default>),
) {
  return parseEnv(
    environment,
    name,
    (text) => check(name, Type.Number({ ...options }), Number(text)),
    options,
  );
}

export function parseIntegerEnv<Default extends number | undefined = never>(
  environment: NodeJS.ProcessEnv,
  name: string,
  options?: Limits | (Limits & Fallback<Default>),
) {
  return parseEnv(
    environment,
    name,
    (text) => check(name, Type.Integer({ ...options }), Number(text)),
    options,
  );
}

export function parseEnumEnv<
  const Member extends string,
  Default extends Member | undefined = never,
>(
  environment: NodeJS.ProcessEnv,
  name: string,
  members: readonly Member[],
  options?: Fallback<Default>,
) {
  return parseEnv(environment, name, (text) => check(name, Type.Enum(members), text), options);
}

function parseEnv<Parsed, Default>(
  environment: NodeJS.ProcessEnv,
  name: string,
  parse: (text: string) => Parsed,
  options: object | Fallback<Default> = {},
): Parsed | Default {
  const text = environment[name];
  if (text === undefined) {
    if ("default" in options) {
      return options.default;
    }
    throw new Error(`${name} must be set`);
  }
  if (text.trim() === "") {
    throw new Error(`${name} must not be blank`);
  }
  return parse(text);
}

function check<Schema extends TSchema>(
  name: string,
  schema: Schema,
  value: unknown,
): Static<Schema> {
  if (Value.Check(schema, value)) {
    return value;
  }
  const [error] = Value.Errors(schema, value);
  throw new Error(
    error?.keyword === "enum"
      ? `${name} must be one of ${error.params.allowedValues.join(", ")}`
      : `${name} ${error?.message}`,
  );
}
