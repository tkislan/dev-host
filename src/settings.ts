import { readFileSync } from "node:fs";
import { LOG_LEVELS, type LogLevel } from "./common/json-logger.ts";

const LOCAL_HOSTNAMES = ["localhost", "127.0.0.1", "[::1]"];

export interface Settings {
  url: URL;
  apiKey: string;
  name: string;
  logLevel: LogLevel;
}

/** Throws an error that names the variable when one is missing, blank or invalid. */
export function readSettings(environment: NodeJS.ProcessEnv, hostname: string): Settings {
  return {
    url: parseUrl(required(environment, "MISSION_CONTROL_URL")),
    apiKey: readApiKey(required(environment, "MISSION_CONTROL_API_KEY_FILE")),
    name: optional(environment, "DEV_HOST_NAME") ?? hostname,
    logLevel: parseLogLevel(optional(environment, "DEV_HOST_LOG_LEVEL") ?? "info"),
  };
}

function required(environment: NodeJS.ProcessEnv, variable: string): string {
  const value = optional(environment, variable);
  if (value === undefined) {
    throw new Error(`${variable} must be set`);
  }
  return value;
}

function optional(environment: NodeJS.ProcessEnv, variable: string): string | undefined {
  const value = environment[variable];
  if (value?.trim() === "") {
    throw new Error(`${variable} must not be blank`);
  }
  return value;
}

function parseUrl(value: string): URL {
  const url = URL.parse(value);
  const isLocal = url?.protocol === "ws:" && LOCAL_HOSTNAMES.includes(url.hostname);
  if (url === null || (url.protocol !== "wss:" && !isLocal)) {
    throw new Error(
      "MISSION_CONTROL_URL must start with wss://, or with ws:// for localhost, 127.0.0.1 or [::1]",
    );
  }
  if (url.href !== `${url.origin}/`) {
    throw new Error("MISSION_CONTROL_URL must have no user name, path, query or fragment");
  }
  return url;
}

function parseLogLevel(value: string): LogLevel {
  const level = LOG_LEVELS.find((name) => name === value);
  if (level === undefined) {
    throw new Error(`DEV_HOST_LOG_LEVEL must be one of ${LOG_LEVELS.join(", ")}`);
  }
  return level;
}

function readApiKey(path: string): string {
  let contents: string;
  try {
    contents = readFileSync(path, "utf8");
  } catch (error) {
    // Node's message quotes the path, which is the key itself when someone sets the variable to it.
    const reason = error instanceof Error && "code" in error ? String(error.code) : "unknown";
    throw new Error(`MISSION_CONTROL_API_KEY_FILE names a file that can't be read: ${reason}`);
  }
  const key = contents.trim();
  if (!/^[\x21-\x7e]+$/.test(key)) {
    throw new Error(
      "MISSION_CONTROL_API_KEY_FILE must name a file that holds only the key, in printable ASCII without spaces",
    );
  }
  return key;
}
