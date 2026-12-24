import { setTimeout as delay } from "node:timers/promises";
import type { GitStatusWatcher } from "./git-status.ts";
import { parseServerNotification } from "./incoming.ts";
import type {
  GitStatus,
  HostNotification,
  Registration,
} from "./protocol/host-notification.schema.d.ts";

const CLOSE_TIMEOUT_MS = 2_000;

export interface ConnectionOptions {
  url: URL;
  apiKey: string;
  registration: Registration;
  gitStatus: Pick<GitStatusWatcher, "read" | "on" | "off">;
  /** How long the server has to confirm the registration, from the start of a connection attempt. */
  registrationTimeoutMs: number;
  retryDelayMs: number;
  signal: AbortSignal;
}

/**
 * Keeps the host connected and registered, and sends its git status, until the signal fires. Returns even if the server
 * never answers the close.
 */
export async function keepConnected(options: ConnectionOptions): Promise<void> {
  const { url, apiKey, retryDelayMs, signal } = options;
  while (!signal.aborted) {
    const socket = new WebSocket(new URL("/api/hosts/connect", url), {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    const endReason = await registerAndWaitForEnd(socket, options);
    if (!signal.aborted) {
      console.error(`${url.host}: ${endReason}. Trying again in ${retryDelayMs / 1_000} seconds.`);
      await delay(retryDelayMs, undefined, { signal }).catch((error: unknown) => {
        if (!signal.aborted) {
          throw error;
        }
      });
    }
  }
}

async function registerAndWaitForEnd(
  socket: WebSocket,
  options: Pick<
    ConnectionOptions,
    "registration" | "gitStatus" | "registrationTimeoutMs" | "signal"
  >,
): Promise<string> {
  const { registration, gitStatus, registrationTimeoutMs, signal } = options;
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
  const stopSending = sendGitStatusOnceRegistered(socket, gitStatus, () => {
    clearTimeout(registrationTimeout);
    console.log(`Connected as ${registration.name}`);
  });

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
  stopSending();
  clearTimeout(registrationTimeout);
  clearTimeout(closeTimeout);
  return endReason;
}

function sendGitStatusOnceRegistered(
  socket: WebSocket,
  gitStatus: ConnectionOptions["gitStatus"],
  onRegistered: () => void,
): () => void {
  function sendStatus(status: GitStatus | null): void {
    send(socket, { jsonrpc: "2.0", method: "gitStatus", params: { status } });
  }

  function receive({ data }: MessageEvent): void {
    if (typeof data === "string" && parseServerNotification(data)?.method === "registered") {
      socket.removeEventListener("message", receive);
      onRegistered();
      sendStatus(gitStatus.read());
      gitStatus.on("change", sendStatus);
    }
  }

  socket.addEventListener("message", receive);
  return () => {
    socket.removeEventListener("message", receive);
    gitStatus.off("change", sendStatus);
  };
}

function send(socket: WebSocket, message: HostNotification): void {
  socket.send(JSON.stringify(message));
}
