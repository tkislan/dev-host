import type { ILogger, LogFields } from "./types.ts";

export const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

/** Takes a whole line, its newline included. */
export interface ILogOutput {
  write(line: string): void;
}

/** Writes each message as one line of JSON to `output`, and drops those below `minimum`. */
export class JsonLogger implements ILogger {
  readonly #minimum: LogLevel;
  readonly #output: ILogOutput;

  constructor(minimum: LogLevel, output: ILogOutput) {
    this.#minimum = minimum;
    this.#output = output;
  }

  debug(message: string, fields?: LogFields): void {
    this.#write("debug", message, fields);
  }

  info(message: string, fields?: LogFields): void {
    this.#write("info", message, fields);
  }

  warn(message: string, fields?: LogFields): void {
    this.#write("warn", message, fields);
  }

  error(message: string, fields?: LogFields): void {
    this.#write("error", message, fields);
  }

  #write(level: LogLevel, message: string, fields?: LogFields): void {
    if (LOG_LEVELS.indexOf(level) < LOG_LEVELS.indexOf(this.#minimum)) {
      return;
    }
    const line = { time: new Date().toISOString(), level, message };
    this.#output.write(`${toJson({ ...line, ...fields, ...line }) ?? toJson(line)}\n`);
  }
}

function toJson(value: LogFields): string | undefined {
  try {
    return JSON.stringify(value, serializeError);
  } catch {
    return undefined;
  }
}

function serializeError(_key: string, value: unknown): unknown {
  if (value instanceof Error) {
    const { name, message, stack, cause } = value;
    return { name, message, stack, cause };
  }
  return value;
}
