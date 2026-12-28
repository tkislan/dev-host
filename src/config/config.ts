import { readFileSync } from "node:fs";
import { LOG_LEVELS } from "../common/json-logger.ts";
import { parseEnumEnv, parseStringEnv } from "./parse-env.ts";

const LOCAL_HOSTNAMES = ["localhost", "127.0.0.1", "[::1]"];
const API_KEY_REGEX = /^[\x21-\x7e]+$/;

export type IConfig = ReturnType<typeof readConfig>;
export const IConfig = Symbol("IConfig");

/** Throws an error that names the variable when a required one is missing, or any is blank or invalid. */
export function readConfig(environment: NodeJS.ProcessEnv, hostname: string) {
  return {
    missionControl: {
      url: parseAppUrlEnv(environment, "MISSION_CONTROL_URL"),
      apiKey: parseApiKeyEnv(environment, "MISSION_CONTROL_API_KEY_FILE"),
    },
    host: {
      name: parseStringEnv(environment, "DEV_HOST_NAME", { default: hostname }),
      logLevel: parseEnumEnv(environment, "DEV_HOST_LOG_LEVEL", LOG_LEVELS, { default: "info" }),
    },
    pi: {
      sessionDirectory: parseStringEnv(environment, "PI_CODING_AGENT_SESSION_DIR", {
        default: undefined,
      }),
    },
  } as const;
}

function parseAppUrlEnv(environment: NodeJS.ProcessEnv, name: string): URL {
  const url = URL.parse(parseStringEnv(environment, name));
  const isLocal = url?.protocol === "ws:" && LOCAL_HOSTNAMES.includes(url.hostname);
  if (url === null || (url.protocol !== "wss:" && !isLocal)) {
    throw new Error(
      `${name} must start with wss://, or with ws:// for localhost, 127.0.0.1 or [::1]`,
    );
  }
  if (url.href !== `${url.origin}/`) {
    throw new Error(`${name} must have no user name, path, query or fragment`);
  }
  return url;
}

function parseApiKeyEnv(environment: NodeJS.ProcessEnv, name: string): string {
  const path = parseStringEnv(environment, name);
  let contents: string;
  try {
    contents = readFileSync(path, "utf8");
  } catch (error) {
    // Node's message quotes the path, which is the key itself when someone sets the variable to it.
    const reason = error instanceof Error && "code" in error ? String(error.code) : "unknown";
    throw new Error(`${name} names a file that can't be read: ${reason}`);
  }
  const key = contents.trim();
  if (!API_KEY_REGEX.test(key)) {
    throw new Error(
      `${name} must name a file that holds only the key, in printable ASCII without spaces`,
    );
  }
  return key;
}
