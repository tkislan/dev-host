import { hostname } from "node:os";
import { JsonLogger } from "./common/json-logger.ts";
import { startServices } from "./common/start-services.ts";
import { readConfig, type IConfig } from "./config/config.ts";
import { createContainer } from "./container.ts";

const RETRY_DELAY_MS = 5_000;
// As long as the server waits for `register`.
const REGISTRATION_TIMEOUT_MS = 10_000;

// Without an `error` listener, writing a log line to a closed pipe or terminal ends the host.
process.stdout.on("error", () => {});

let config: IConfig;
try {
  config = readConfig();
} catch (error) {
  new JsonLogger("error", process.stdout).error(
    error instanceof Error ? error.message : String(error),
  );
  process.exit(1);
}

const stop = Promise.withResolvers<void>();
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(signal, () => stop.resolve());
}

const container = createContainer({
  config,
  logger: new JsonLogger(config.host.logLevel, process.stdout),
  gitStatus: { directory: process.cwd() },
  connection: {
    hostname: hostname(),
    registrationTimeoutMs: REGISTRATION_TIMEOUT_MS,
    retryDelayMs: RETRY_DELAY_MS,
  },
});
const services = startServices(container);

await stop.promise;
await services.dispose();
process.exit(0);
