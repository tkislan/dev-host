import { EventEmitter } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import type { IHostService, ILogger } from "../common/types.ts";
import type { IConfig } from "../config/config.ts";
import type { HostNotification, Registration } from "../protocol/host-notification.schema.d.ts";
import { answerCall } from "./calls.ts";
import { parseMessage } from "./incoming.ts";
import type {
  IAppConnection,
  IConnectionOptions,
  IFilesHandler,
  IGitHandler,
  IGitHubHandler,
  ISessionsHandler,
} from "./types.ts";

const CLOSE_TIMEOUT_MS = 2_000;

/**
 * Keeps the host connected and registered. `dispose()` waits for the handlers that still run, but not for a server that
 * never answers the close.
 */
export class AppConnection implements IAppConnection, IHostService {
  readonly events: IAppConnection["events"] = new EventEmitter();
  private readonly config: IConfig;
  private readonly options: IConnectionOptions;
  private readonly logger: ILogger;
  private readonly files: IFilesHandler;
  private readonly sessions: ISessionsHandler;
  private readonly git: IGitHandler;
  private readonly github: IGitHubHandler;
  private readonly stop = new AbortController();
  private readonly answering = new Set<Promise<unknown>>();
  private registeredSocket: WebSocket | undefined;
  private stopped: Promise<void> | undefined;

  constructor(
    config: IConfig,
    options: IConnectionOptions,
    logger: ILogger,
    files: IFilesHandler,
    sessions: ISessionsHandler,
    git: IGitHandler,
    github: IGitHubHandler,
  ) {
    this.config = config;
    this.options = options;
    this.logger = logger;
    this.files = files;
    this.sessions = sessions;
    this.git = git;
    this.github = github;
  }

  activate(): void {
    this.stopped = this.keepConnected();
  }

  async dispose(): Promise<void> {
    this.stop.abort();
    await this.stopped;
    await Promise.all(this.answering);
  }

  get unsentBytes(): number {
    return this.registeredSocket?.bufferedAmount ?? 0;
  }

  send(message: HostNotification): void {
    if (this.registeredSocket !== undefined) {
      send(this.registeredSocket, message);
    }
  }

  private async keepConnected(): Promise<void> {
    const { url, apiKey } = this.config.missionControl;
    const { hostname, registrationTimeoutMs, retryDelayMs } = this.options;
    const registration = { name: this.config.host.name, hostname };
    const { signal } = this.stop;
    while (!signal.aborted) {
      const socket = new WebSocket(new URL("/api/hosts/connect", url), {
        headers: { Authorization: `Bearer ${apiKey}` },
      });
      const endReason = await registerAndWaitForEnd(socket, {
        registration,
        registrationTimeoutMs,
        logger: this.logger,
        signal,
        onRegistered: () => {
          this.registeredSocket = socket;
          socket.addEventListener("message", ({ data }) => this.receive(socket, data));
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

  private receive(socket: WebSocket, data: unknown): void {
    const message = parseMessage(data);
    if (message === undefined) {
      return;
    }
    switch (message.type) {
      case "call":
        this.track(answerCall(socket, this.files, this.sessions, this.git, this.github, message));
        break;
      case "notification":
        this.events.emit("notification", message);
        break;
      default:
        message satisfies never;
    }
  }

  private track(answered: Promise<void>): void {
    const tracked: Promise<unknown> = answered.finally(() => this.answering.delete(tracked));
    this.answering.add(tracked);
  }
}

async function registerAndWaitForEnd(
  socket: WebSocket,
  options: {
    registration: Registration;
    registrationTimeoutMs: number;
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
    const message = parseMessage(data);
    if (message === undefined) {
      return;
    }
    switch (message.type) {
      case "call":
        // The server makes no calls before it has confirmed the registration.
        break;
      case "notification":
        if (message.method === "registered") {
          socket.removeEventListener("message", receive);
          clearTimeout(registrationTimeout);
          logger.info(`Connected as ${registration.name}`);
          onRegistered();
        }
        break;
      default:
        message satisfies never;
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
