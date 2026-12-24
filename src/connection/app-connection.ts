import { setTimeout as delay } from "node:timers/promises";
import type { IRunningServices } from "../common/start-services.ts";
import type { IHostService, ILogger } from "../common/types.ts";
import type { HostNotification } from "../protocol/host-notification.schema.d.ts";
import { parseServerNotification } from "./incoming.ts";
import type { IConnectionOptions, IRegisteredServicesFactory } from "./types.ts";

const CLOSE_TIMEOUT_MS = 2_000;

/**
 * Keeps the host connected and registered, and runs the services that need that. `dispose()` finishes even if the
 * server never answers the close.
 */
export class AppConnection implements IHostService {
  readonly #options: IConnectionOptions;
  readonly #registeredServices: IRegisteredServicesFactory;
  readonly #logger: ILogger;
  readonly #stop = new AbortController();
  #stopped: Promise<void> | undefined;

  constructor(
    options: IConnectionOptions,
    registeredServices: IRegisteredServicesFactory,
    logger: ILogger,
  ) {
    this.#options = options;
    this.#registeredServices = registeredServices;
    this.#logger = logger;
  }

  activate(): void {
    this.#stopped = this.#keepConnected();
  }

  async dispose(): Promise<void> {
    this.#stop.abort();
    await this.#stopped;
  }

  async #keepConnected(): Promise<void> {
    const { url, apiKey, retryDelayMs } = this.#options;
    const { signal } = this.#stop;
    while (!signal.aborted) {
      const socket = new WebSocket(new URL("/api/hosts/connect", url), {
        headers: { Authorization: `Bearer ${apiKey}` },
      });
      const endReason = await registerAndWaitForEnd(socket, {
        ...this.#options,
        registeredServices: this.#registeredServices,
        logger: this.#logger,
        signal,
      });
      if (!signal.aborted) {
        this.#logger.error(
          `${url.host}: ${endReason}. Trying again in ${retryDelayMs / 1_000} seconds.`,
        );
        await delay(retryDelayMs, undefined, { signal }).catch((error: unknown) => {
          if (!signal.aborted) {
            throw error;
          }
        });
      }
    }
  }
}

async function registerAndWaitForEnd(
  socket: WebSocket,
  options: Pick<IConnectionOptions, "registration" | "registrationTimeoutMs"> & {
    registeredServices: IRegisteredServicesFactory;
    logger: ILogger;
    signal: AbortSignal;
  },
): Promise<string> {
  const { registration, registeredServices, registrationTimeoutMs, logger, signal } = options;
  const ended = Promise.withResolvers<string>();
  let opened = false;
  let closeTimeout: NodeJS.Timeout | undefined;
  let services: IRunningServices | undefined;

  function end(reason: string): void {
    ended.resolve(opened ? reason : "The server can't be reached, or it refused the API key");
  }

  function close(): void {
    closeTimeout = setTimeout(end, CLOSE_TIMEOUT_MS, "The server didn't answer the close");
    socket.close(1000);
  }

  const registrationTimeout = setTimeout(() => {
    // Resolved before the close, which can fire `error` at once and give that as the reason.
    ended.resolve(
      `The server didn't confirm the registration within ${registrationTimeoutMs / 1_000} seconds`,
    );
    socket.close(1000);
  }, registrationTimeoutMs);

  function receive({ data }: MessageEvent): void {
    if (typeof data === "string" && parseServerNotification(data)?.method === "registered") {
      socket.removeEventListener("message", receive);
      clearTimeout(registrationTimeout);
      logger.info(`Connected as ${registration.name}`);
      services = registeredServices.create({ send: (message) => send(socket, message) });
    }
  }

  socket.addEventListener("message", receive);
  socket.addEventListener("open", () => {
    opened = true;
    send(socket, { jsonrpc: "2.0", method: "register", params: registration });
  });
  socket.addEventListener("error", () => end("The connection failed"));
  socket.addEventListener("close", (event) => {
    end(`The connection closed (code ${event.code}, reason "${event.reason}")`);
  });
  signal.addEventListener("abort", close);

  const endReason = await ended.promise;
  signal.removeEventListener("abort", close);
  socket.removeEventListener("message", receive);
  clearTimeout(registrationTimeout);
  clearTimeout(closeTimeout);
  await services?.dispose();
  return endReason;
}

function send(socket: WebSocket, message: HostNotification): void {
  socket.send(JSON.stringify(message));
}
