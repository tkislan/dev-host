import { setTimeout as delay } from "node:timers/promises";
import type { HostNotification, Registration } from "./protocol/host-notification.schema.d.ts";

const CLOSE_TIMEOUT_MS = 2_000;

export interface ConnectionOptions {
  url: URL;
  apiKey: string;
  registration: Registration;
  retryDelayMs: number;
  signal: AbortSignal;
}

/** Keeps the host connected and registered until the signal fires. Returns even if the server never answers the close. */
export async function keepConnected(options: ConnectionOptions): Promise<void> {
  const { url, apiKey, registration, retryDelayMs, signal } = options;
  while (!signal.aborted) {
    const socket = new WebSocket(new URL("/api/hosts/connect", url), {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    const endReason = await registerAndWaitForEnd(socket, registration, signal);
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
  registration: Registration,
  signal: AbortSignal,
): Promise<string> {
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

  socket.addEventListener("open", () => {
    opened = true;
    const message: HostNotification = { jsonrpc: "2.0", method: "register", params: registration };
    socket.send(JSON.stringify(message));
    console.log(`Connected as ${registration.name}`);
  });
  socket.addEventListener("error", () => end("The connection failed"));
  socket.addEventListener("close", (event) => {
    end(`The connection closed (code ${event.code}, reason "${event.reason}")`);
  });
  signal.addEventListener("abort", close);

  const endReason = await ended.promise;
  signal.removeEventListener("abort", close);
  clearTimeout(closeTimeout);
  return endReason;
}
