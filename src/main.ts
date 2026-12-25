import { hostname } from "node:os";
import { JsonLogger } from "./common/json-logger.ts";
import { startServices } from "./common/start-services.ts";
import { IHostService } from "./common/types.ts";
import { createContainer } from "./container.ts";
import { readSettings, type Settings } from "./settings.ts";

const RETRY_DELAY_MS = 5_000;
// As long as the server waits for `register`.
const REGISTRATION_TIMEOUT_MS = 10_000;
// As long as the app waits for a call that makes no progress.
const CONTENT_TIMEOUT_MS = 60_000;

// Without an `error` listener, writing a log line to a closed pipe or terminal ends the host.
process.stdout.on("error", () => {});

const machine = hostname();
let settings: Settings;
try {
  settings = readSettings(process.env, machine);
} catch (error) {
  new JsonLogger("error", process.stdout).error(
    error instanceof Error ? error.message : String(error),
  );
  process.exit(1);
}

const stop = Promise.withResolvers<void>();
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => stop.resolve());
}

const container = createContainer({
  logger: new JsonLogger(settings.logLevel, process.stdout),
  gitStatus: { directory: process.cwd() },
  connection: {
    url: settings.url,
    apiKey: settings.apiKey,
    registration: { name: settings.name, hostname: machine },
    registrationTimeoutMs: REGISTRATION_TIMEOUT_MS,
    retryDelayMs: RETRY_DELAY_MS,
    contentTimeoutMs: CONTENT_TIMEOUT_MS,
  },
});
const services = startServices(container, IHostService);

await stop.promise;
await services.dispose();
process.exit(0);
