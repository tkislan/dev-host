import { writeFileSync } from "node:fs";
import { join } from "node:path";

export function createPiEnvironment(agentDirectory: string): NodeJS.ProcessEnv {
  const settings = {
    extensions: [join(import.meta.dirname, "fake-model.ts")],
    defaultProvider: "fake",
    defaultModel: "fake-1",
  };
  writeFileSync(join(agentDirectory, "settings.json"), JSON.stringify(settings));
  // Without a key, Pi sometimes misses the extension's model.
  const auth = { fake: { type: "api_key", key: "made-up" } };
  writeFileSync(join(agentDirectory, "auth.json"), JSON.stringify(auth));
  return {
    PATH: process.env.PATH,
    HOME: agentDirectory,
    PI_CODING_AGENT_DIR: agentDirectory,
    PI_OFFLINE: "1",
  };
}
