import { cpSync } from "node:fs";
import { join } from "node:path";

export function createPiEnvironment(agentDirectory: string): NodeJS.ProcessEnv {
  cpSync(join(import.meta.dirname, "fake-pi"), agentDirectory, { recursive: true });
  return {
    PATH: process.env.PATH,
    HOME: agentDirectory,
    PI_CODING_AGENT_DIR: agentDirectory,
    PI_OFFLINE: "1",
  };
}
