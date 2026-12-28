import { readFileSync } from "node:fs";
import { Type, type StaticDecode } from "typebox";
import { LOG_LEVELS } from "../common/json-logger.ts";
import { decodeSettings, nonEmptyString, url } from "./setting-types.ts";

const LOCAL_HOSTNAMES = ["localhost", "127.0.0.1", "[::1]"];
const API_KEY_REGEX = /^[\x21-\x7e]+$/;

const configSchema = Type.Object({
  missionControl: Type.Object({
    url: appUrl(),
    apiKey: apiKey(),
  }),
  host: Type.Object({
    name: nonEmptyString(),
    logLevel: Type.Enum(LOG_LEVELS),
  }),
  pi: Type.Object({
    sessionDirectory: Type.Optional(nonEmptyString()),
  }),
});

export type IConfig = StaticDecode<typeof configSchema>;
export const IConfig = Symbol("IConfig");

const VARIABLES = {
  missionControl: {
    url: "MISSION_CONTROL_URL",
    apiKey: "MISSION_CONTROL_API_KEY_FILE",
  },
  host: {
    name: "DEV_HOST_NAME",
    logLevel: "DEV_HOST_LOG_LEVEL",
  },
  pi: {
    sessionDirectory: "PI_CODING_AGENT_SESSION_DIR",
  },
};

/** Throws an error that names the variable when one is missing, blank or invalid. */
export function readConfig(environment: NodeJS.ProcessEnv, hostname: string): IConfig {
  return decodeSettings(
    configSchema,
    {
      missionControl: {
        url: environment.MISSION_CONTROL_URL,
        apiKey: readApiKey(environment.MISSION_CONTROL_API_KEY_FILE),
      },
      host: {
        name: environment.DEV_HOST_NAME ?? hostname,
        logLevel: environment.DEV_HOST_LOG_LEVEL ?? "info",
      },
      pi: {
        sessionDirectory: environment.PI_CODING_AGENT_SESSION_DIR,
      },
    },
    VARIABLES,
  );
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

function apiKey() {
  return Type.Refine(
    Type.String(),
    (value) => API_KEY_REGEX.test(value),
    () => "must name a file that holds only the key, in printable ASCII without spaces",
  );
}

function readApiKey(path: string | undefined): string | undefined {
  if (path === undefined) {
    return undefined;
  }
  try {
    return readFileSync(path, "utf8").trim();
  } catch (error) {
    // Node's message quotes the path, which is the key itself when someone sets the variable to it.
    const reason = error instanceof Error && "code" in error ? String(error.code) : "unknown";
    throw new Error(`MISSION_CONTROL_API_KEY_FILE names a file that can't be read: ${reason}`);
  }
}
