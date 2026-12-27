import { readFileSync } from "node:fs";
import { Type } from "typebox";
import { LOG_LEVELS } from "../common/json-logger.ts";
import { decodeEnvironment, nonEmptyString, url } from "./environment.ts";
import type { IConfig } from "./types.ts";

const LOCAL_HOSTNAMES = ["localhost", "127.0.0.1", "[::1]"];

const environmentSchema = Type.Object({
  MISSION_CONTROL_URL: appUrl(),
  MISSION_CONTROL_API_KEY_FILE: nonEmptyString(),
  DEV_HOST_NAME: Type.Optional(nonEmptyString()),
  DEV_HOST_LOG_LEVEL: Type.Optional(Type.Enum(LOG_LEVELS)),
  PI_CODING_AGENT_SESSION_DIR: Type.Optional(nonEmptyString()),
});

/** Throws an error that names the variable when one is missing, blank or invalid. */
export function readConfig(environment: NodeJS.ProcessEnv, hostname: string): IConfig {
  const variables = decodeEnvironment(environmentSchema, environment);
  return {
    missionControl: {
      url: variables.MISSION_CONTROL_URL,
      apiKey: readApiKey(variables.MISSION_CONTROL_API_KEY_FILE),
    },
    host: {
      name: variables.DEV_HOST_NAME ?? hostname,
      logLevel: variables.DEV_HOST_LOG_LEVEL ?? "info",
    },
    pi: { sessionDirectory: variables.PI_CODING_AGENT_SESSION_DIR },
  };
}

function appUrl() {
  const encrypted = Type.Refine(
    url(),
    isEncryptedOrLocal,
    () => "must start with wss://, or with ws:// for localhost, 127.0.0.1 or [::1]",
  );
  return Type.Refine(encrypted, isOrigin, () => "must have no user name, path, query or fragment");
}

// `Value.Errors` runs every check of a value, also after one has failed, so these get invalid URLs too.
function isEncryptedOrLocal(value: string): boolean {
  const parsed = URL.parse(value);
  return (
    parsed?.protocol === "wss:" ||
    (parsed?.protocol === "ws:" && LOCAL_HOSTNAMES.includes(parsed.hostname))
  );
}

function isOrigin(value: string): boolean {
  const parsed = URL.parse(value);
  return parsed !== null && parsed.href === `${parsed.origin}/`;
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
