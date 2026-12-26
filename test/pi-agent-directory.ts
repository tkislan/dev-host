import { writeFileSync } from "node:fs";
import { join } from "node:path";

/** Sets Pi up with the fake model in an existing folder, and returns all that Pi needs in its environment. */
export function writePiAgentDirectory(directory: string) {
  const settings = {
    extensions: [join(import.meta.dirname, "fake-model.ts")],
    defaultProvider: "fake",
    defaultModel: "fake-1",
  };
  writeFileSync(join(directory, "settings.json"), JSON.stringify(settings));
  // Without a key, Pi doesn't find the extension's model in every start.
  const auth = { fake: { type: "api_key", key: "made-up" } };
  writeFileSync(join(directory, "auth.json"), JSON.stringify(auth));
  return {
    PATH: process.env.PATH,
    HOME: directory,
    PI_CODING_AGENT_DIR: directory,
    PI_OFFLINE: "1",
  };
}
