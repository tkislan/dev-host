import { hostname } from "node:os";
import { keepConnected } from "./connection.ts";
import { readSettings, type Settings } from "./settings.ts";

const RETRY_DELAY_MS = 5_000;

const machine = hostname();
let settings: Settings;
try {
  settings = readSettings(process.env, machine);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}

const stop = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => stop.abort());
}

await keepConnected({
  url: settings.url,
  apiKey: settings.apiKey,
  registration: { name: settings.name, hostname: machine },
  retryDelayMs: RETRY_DELAY_MS,
  signal: stop.signal,
});
process.exit(0);
