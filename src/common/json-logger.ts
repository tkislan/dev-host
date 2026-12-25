import type { ILogger, LogFields } from "./types.ts";

export const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

// Node keeps what a reader hasn't taken in memory, without a limit of its own.
const MAX_WAITING_CHARACTERS = 1_000_000;

export interface ILogOutput {
  /** How many characters wait in memory to be written. */
  readonly writableLength: number;
  /** Takes a whole line, its newline included. */
  write(line: string): void;
}

/**
 * Writes each message as one line of JSON to `output`, and drops those below `minimum`. Also drops lines while too many
 * characters wait in `output`, and logs how many lines it dropped before the next one it writes.
 */
export class JsonLogger implements ILogger {
  private readonly minimum: LogLevel;
  private readonly output: ILogOutput;
  private dropped = 0;

  constructor(minimum: LogLevel, output: ILogOutput) {
    this.minimum = minimum;
    this.output = output;
  }

  debug(message: string, fields?: LogFields): void {
    this.write("debug", message, fields);
  }

  info(message: string, fields?: LogFields): void {
    this.write("info", message, fields);
  }

  warn(message: string, fields?: LogFields): void {
    this.write("warn", message, fields);
  }

  error(message: string, fields?: LogFields): void {
    this.write("error", message, fields);
  }

  private write(level: LogLevel, message: string, fields?: LogFields): void {
    if (LOG_LEVELS.indexOf(level) < LOG_LEVELS.indexOf(this.minimum)) {
      return;
    }
    if (this.output.writableLength > MAX_WAITING_CHARACTERS) {
      this.dropped += 1;
      return;
    }
    if (this.dropped > 0) {
      const dropped = this.dropped;
      this.dropped = 0;
      this.writeLine("error", "Dropped log lines that nobody was reading", { dropped });
    }
    this.writeLine(level, message, fields);
  }

  private writeLine(level: LogLevel, message: string, fields?: LogFields): void {
    const line = { time: new Date().toISOString(), level, message };
    this.output.write(`${toJson({ ...line, ...fields, ...line }) ?? toJson(line)}\n`);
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
