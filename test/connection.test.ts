import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { afterEach, beforeEach, test } from "node:test";
import { keepConnected } from "../src/connection.ts";

const NAME_TAKEN = Buffer.from("name is taken");
const NAME_TAKEN_CLOSE_FRAME = Buffer.from([
  0x88,
  2 + NAME_TAKEN.length,
  1008 >> 8,
  1008 & 0xff,
  ...NAME_TAKEN,
]);

const TIMEOUT = { timeout: 10_000 };

interface Handshake {
  request: IncomingMessage;
  socket: Duplex;
}

let server: Server;
let url: string;
const sockets = new Set<Duplex>();

beforeEach(async () => {
  server = createServer().listen(0, "127.0.0.1");
  server.on("connection", (socket) => sockets.add(socket));
  await once(server, "listening");
  const address = server.address();
  assert(typeof address === "object" && address !== null);
  url = `ws://127.0.0.1:${address.port}`;
});

afterEach(() => {
  server.close();
  for (const socket of sockets) {
    socket.destroy();
  }
});

await test(
  "tries again after a refused handshake and after a close, one connection at a time, until stopped",
  TIMEOUT,
  async (t) => {
    const errorLog = t.mock.method(console, "error", () => {});
    t.mock.method(console, "log", () => {});
    const handshakes = t.mock.fn();
    server.on("upgrade", handshakes);
    const stop = new AbortController();
    t.after(() => stop.abort());
    const registration = {
      jsonrpc: "2.0",
      method: "register",
      params: { name: "build-box", hostname: "ip-10-0-0-1" },
    };

    const stopped = keepConnected({
      url: new URL(url),
      apiKey: "key-1",
      registration: { name: "build-box", hostname: "ip-10-0-0-1" },
      retryDelayMs: 10,
      signal: stop.signal,
    });
    const refused = await nextHandshake();
    refused.socket.end("HTTP/1.1 503 Service Unavailable\r\n\r\n");

    const second = await nextHandshake();
    accept(second);
    assert.equal(second.request.url, "/api/hosts/connect");
    assert.equal(second.request.headers.authorization, "Bearer key-1");
    assert.deepEqual(await receiveMessage(second.socket), registration);
    assert.equal(handshakes.mock.callCount(), 2);
    second.socket.end(NAME_TAKEN_CLOSE_FRAME);

    const third = await nextHandshake();
    accept(third);
    assert.deepEqual(await receiveMessage(third.socket), registration);
    assert.equal(handshakes.mock.callCount(), 3);
    assert.match(errorLog.mock.calls[1]?.arguments[0], /name is taken/);

    errorLog.mock.mockImplementationOnce(() => stop.abort());
    third.socket.destroy();
    await stopped;
  },
);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  await test(
    `exits with code 0 after ${signal} though the server never answers the close`,
    TIMEOUT,
    async (t) => {
      const directory = mkdtempSync(join(tmpdir(), "dev-host-"));
      t.after(() => rmSync(directory, { recursive: true }));
      const keyFile = join(directory, "api-key");
      writeFileSync(keyFile, "key-1");

      const host = spawn(process.execPath, [join(import.meta.dirname, "../src/main.ts")], {
        env: { MISSION_CONTROL_URL: url, MISSION_CONTROL_API_KEY_FILE: keyFile },
        stdio: ["ignore", "ignore", "inherit"],
      });
      t.after(() => host.kill("SIGKILL"));
      const handshake = await nextHandshake();
      accept(handshake);
      await once(handshake.socket, "data");

      host.kill(signal);
      assert.deepEqual(await once(host, "exit"), [0, null]);
    },
  );
}

function nextHandshake(): Promise<Handshake> {
  return new Promise((resolve) => {
    server.once("upgrade", (request, socket) => resolve({ request, socket }));
  });
}

function accept({ request, socket }: Handshake): void {
  const key = `${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`;
  socket.write(
    [
      "HTTP/1.1 101 Switching Protocols",
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Accept: ${createHash("sha1").update(key).digest("base64")}`,
      "\r\n",
    ].join("\r\n"),
  );
}

/** Reads a message of less than 126 bytes, which a client sends as one masked frame. */
async function receiveMessage(socket: Duplex): Promise<unknown> {
  const frame = await new Promise<Buffer>((resolve) => {
    socket.once("data", resolve);
  });
  const mask = frame.subarray(2, 6);
  const payload = frame.subarray(6).map((byte, index) => byte ^ mask.readUInt8(index % 4));
  return JSON.parse(Buffer.from(payload).toString());
}
