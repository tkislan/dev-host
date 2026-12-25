import { EventEmitter } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import type { IHostService, ILogger } from "../common/types.ts";
import type { HostNotification } from "../protocol/host-notification.schema.d.ts";
import { ConnectionCalls } from "./calls.ts";
import { parseServerNotification } from "./incoming.ts";
import type {
  CallHandler,
  CallHandlers,
  CallMethod,
  IAppConnection,
  IConnectionOptions,
} from "./types.ts";

const CLOSE_TIMEOUT_MS = 2_000;

/**
 * Keeps the host connected and registered. `dispose()` waits for the handlers that still run, but not for a server that
 * never answers the close.
 */
export class AppConnection implements IAppConnection, IHostService {
  readonly events = new EventEmitter<{ registered: [] }>();
  private readonly options: IConnectionOptions;
  private readonly logger: ILogger;
  private readonly stop = new AbortController();
  private readonly handlers: CallHandlers = {};
  private readonly answering = new Set<Promise<unknown>>();
  private registeredSocket: WebSocket | undefined;
  private stopped: Promise<void> | undefined;

  constructor(options: IConnectionOptions, logger: ILogger) {
    this.options = options;
    this.logger = logger;
  }

  activate(): void {
    this.stopped = this.keepConnected();
  }

  async dispose(): Promise<void> {
    this.stop.abort();
    await this.stopped;
    await Promise.all(this.answering);
  }

  send(message: HostNotification): void {
    if (this.registeredSocket !== undefined) {
      send(this.registeredSocket, message);
    }
  }

  handle<Method extends CallMethod>(method: Method, handler: CallHandler<Method>): void {
    // TypeScript can't tell that the handler fits the whole map, only a view of it with this one method.
    const slot: { [Name in Method]?: CallHandler<Name> } = this.handlers;
    slot[method] = handler;
  }

  private async keepConnected(): Promise<void> {
    const { url, apiKey, retryDelayMs } = this.options;
    const { signal } = this.stop;
    while (!signal.aborted) {
      const socket = new WebSocket(new URL("/api/hosts/connect", url), {
        headers: { Authorization: `Bearer ${apiKey}` },
      });
      socket.binaryType = "arraybuffer";
      const endReason = await registerAndWaitForEnd(socket, {
        ...this.options,
        logger: this.logger,
        signal,
        onRegistered: () => {
          this.registeredSocket = socket;
          this.answerCalls(socket);
          this.events.emit("registered");
        },
      });
      this.registeredSocket = undefined;
      if (!signal.aborted) {
        this.logger.error(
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

  private answerCalls(socket: WebSocket): void {
    const calls = new ConnectionCalls(socket, this.handlers);
    socket.addEventListener("message", ({ data }) => this.track(calls.receive(data)));
  }

  private track(received: Promise<void>): void {
    const tracked: Promise<unknown> = received.finally(() => this.answering.delete(tracked));
    this.answering.add(tracked);
  }
}

async function registerAndWaitForEnd(
  socket: WebSocket,
  options: Pick<IConnectionOptions, "registration" | "registrationTimeoutMs"> & {
    logger: ILogger;
    signal: AbortSignal;
    onRegistered: () => void;
  },
): Promise<string> {
  const { registration, registrationTimeoutMs, logger, signal, onRegistered } = options;
  const ended = Promise.withResolvers<string>();
  let opened = false;
  let closeTimeout: NodeJS.Timeout | undefined;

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
      onRegistered();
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
  return endReason;
}

function send(socket: WebSocket, message: HostNotification): void {
  socket.send(JSON.stringify(message));
}
