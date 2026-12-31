import { readFileSync } from "node:fs";
import { LOG_LEVELS } from "../common/json-logger.ts";
import { parseEnumEnv, parseStringEnv } from "./parse-env.ts";

const LOCAL_HOSTNAMES = ["localhost", "127.0.0.1", "[::1]"];
const API_KEY_REGEX = /^[\x21-\x7e]+$/;
// The app refuses any other name.
const HOST_NAME_REGEX = /^[a-z0-9_-]+$/;
// The app gives up on a call after 60 seconds, and then can't tell whether the prompt arrived.
const PROMPT_WAIT_LIMIT_MS: number = 50_000;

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
      name: parseHostNameEnv(environment, "DEV_HOST_NAME", hostname),
      logLevel: parseEnumEnv(environment, "DEV_HOST_LOG_LEVEL", LOG_LEVELS, { default: "info" }),
      promptWaitLimitMs: PROMPT_WAIT_LIMIT_MS,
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

function parseHostNameEnv(environment: NodeJS.ProcessEnv, name: string, hostname: string): string {
  const hostName = parseStringEnv(environment, name, { default: hostname });
  if (!HOST_NAME_REGEX.test(hostName)) {
    throw new Error(
      `${name} must have only a-z, 0-9, - and _, and must be set when the machine's hostname has other characters`,
    );
  }
  return hostName;
}
