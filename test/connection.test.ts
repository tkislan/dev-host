import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { text } from "node:stream/consumers";
import { afterEach, beforeEach, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { keepConnected, type ConnectionOptions } from "../src/connection.ts";
import type { GitStatus } from "../src/protocol/host-notification.schema.d.ts";

const NAME_TAKEN = Buffer.from("name is taken");
const NAME_TAKEN_CLOSE_FRAME = Buffer.from([
  0x88,
  2 + NAME_TAKEN.length,
  1008 >> 8,
  1008 & 0xff,
  ...NAME_TAKEN,
]);

const TEXT = 0x1;
const CLOSE = 0x8;
const PING = 0x9;
const PONG = 0xa;

const REGISTERED = JSON.stringify({ jsonrpc: "2.0", method: "registered" });
const REGISTRATION = { name: "build-box", hostname: "ip-10-0-0-1" };
const REGISTER = { jsonrpc: "2.0", method: "register", params: REGISTRATION };

const TIMEOUT = { timeout: 10_000 };

interface Handshake {
  request: IncomingMessage;
  socket: Duplex;
}

class StubWatcher {
  events = new EventEmitter<{ change: [GitStatus | null] }>();
  status: GitStatus | null = { head: "branch", branch: "main", commit: "1".repeat(40) };
  read = () => this.status;

  change(status: GitStatus | null): void {
    this.status = status;
    this.events.emit("change", status);
  }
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
  "sends the git status once registered, and registers again after a refusal and a close",
  TIMEOUT,
  async (t) => {
    const errorLog = t.mock.method(console, "error", () => {});
    const log = t.mock.method(console, "log", () => {});
    const handshakes = t.mock.fn();
    server.on("upgrade", handshakes);
    const stop = new AbortController();
    t.after(() => stop.abort());
    const gitStatus = new StubWatcher();
    const registrationTimeoutMs = 500;

    const stopped = keepConnected({
      ...connectionOptions(gitStatus, stop.signal),
      registrationTimeoutMs,
    });
    const refused = await nextHandshake();
    refused.socket.end("HTTP/1.1 503 Service Unavailable\r\n\r\n");

    const second = await nextHandshake();
    accept(second);
    assert.equal(second.request.url, "/api/hosts/connect");
    assert.equal(second.request.headers.authorization, "Bearer key-1");
    assert.deepEqual(await receiveMessage(second.socket), REGISTER);
    assert.equal(handshakes.mock.callCount(), 2);
    second.socket.end(NAME_TAKEN_CLOSE_FRAME);

    const third = await nextHandshake();
    accept(third);
    assert.deepEqual(await receiveMessage(third.socket), REGISTER);
    assert.equal(handshakes.mock.callCount(), 3);
    assert.match(errorLog.mock.calls[1]?.arguments[0], /name is taken/);

    gitStatus.change({ head: "detached", commit: "2".repeat(40) });
    sendFrame(third.socket, TEXT, "not JSON");
    sendFrame(third.socket, TEXT, JSON.stringify({ method: "registered" }));
    await assertNothingSent(third.socket);
    assert.equal(log.mock.callCount(), 0);

    assert.deepEqual(await confirmRegistration(third.socket), gitStatusMessage(gitStatus.status));
    assert.deepEqual(log.mock.calls[0]?.arguments, ["Connected as build-box"]);
    await delay(registrationTimeoutMs + 100);

    sendFrame(third.socket, TEXT, REGISTERED);
    await assertNothingSent(third.socket);
    gitStatus.change(null);
    assert.deepEqual(await receiveMessage(third.socket), gitStatusMessage(null));
    await assertNothingSent(third.socket);
    assert.equal(log.mock.callCount(), 1);

    third.socket.destroy();
    const fourth = await nextHandshake();
    assert.equal(gitStatus.events.listenerCount("change"), 0);
    gitStatus.change({ head: "unborn" });
    accept(fourth);
    assert.deepEqual(await receiveMessage(fourth.socket), REGISTER);
    assert.deepEqual(
      await confirmRegistration(fourth.socket),
      gitStatusMessage({ head: "unborn" }),
    );

    errorLog.mock.mockImplementationOnce(() => stop.abort());
    fourth.socket.destroy();
    await stopped;
  },
);

await test(
  "gives up on a connection that isn't confirmed in time, without waiting for the server",
  TIMEOUT,
  async (t) => {
    const errorLog = t.mock.method(console, "error", () => {});
    const stop = new AbortController();
    t.after(() => stop.abort());

    const stopped = keepConnected({
      ...connectionOptions(new StubWatcher(), stop.signal),
      registrationTimeoutMs: 500,
    });
    await nextHandshake();
    const unconfirmed = await nextHandshake();
    accept(unconfirmed);
    assert.deepEqual(await receiveMessage(unconfirmed.socket), REGISTER);
    await nextHandshake();

    assert.equal((await receiveFrame(unconfirmed.socket)).opcode, CLOSE);
    assert.match(
      errorLog.mock.calls[0]?.arguments[0],
      /didn't confirm the registration within 0\.5 seconds/,
    );
    assert.match(
      errorLog.mock.calls[1]?.arguments[0],
      /didn't confirm the registration within 0\.5 seconds/,
    );

    stop.abort();
    await stopped;
  },
);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  await test(
    `reports no repository, and exits with code 0 after ${signal} though the server never answers the close`,
    TIMEOUT,
    async (t) => {
      const directory = mkdtempSync(join(tmpdir(), "dev-host-"));
      t.after(() => rmSync(directory, { recursive: true }));
      const keyFile = join(directory, "api-key");
      writeFileSync(keyFile, "key-1");

      const host = spawn(process.execPath, [join(import.meta.dirname, "../src/main.ts")], {
        cwd: directory,
        env: { MISSION_CONTROL_URL: url, MISSION_CONTROL_API_KEY_FILE: keyFile },
        stdio: ["ignore", "ignore", "pipe"],
      });
      t.after(() => host.kill("SIGKILL"));
      const errorOutput = text(host.stderr);
      const handshake = await nextHandshake();
      accept(handshake);
      await receiveMessage(handshake.socket);
      assert.deepEqual(await confirmRegistration(handshake.socket), gitStatusMessage(null));

      host.kill(signal);
      assert.deepEqual(await once(host, "exit"), [0, null]);
      assert.match(await errorOutput, /^Git status of .+NotFound.+\n$/);
    },
  );
}

function connectionOptions(
  gitStatus: ConnectionOptions["gitStatus"],
  signal: AbortSignal,
): ConnectionOptions {
  return {
    url: new URL(url),
    apiKey: "key-1",
    registration: REGISTRATION,
    gitStatus,
    registrationTimeoutMs: 10_000,
    retryDelayMs: 10,
    signal,
  };
}

function gitStatusMessage(status: GitStatus | null): unknown {
  return { jsonrpc: "2.0", method: "gitStatus", params: { status } };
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

/** Takes a payload of less than 126 bytes. */
function sendFrame(socket: Duplex, opcode: number, payload: string): void {
  const data = Buffer.from(payload);
  socket.write(Buffer.concat([Buffer.from([0x80 | opcode, data.length]), data]));
}

/** Node's client sends each message as one frame. */
async function receiveFrame(socket: Duplex): Promise<{ opcode: number; payload: Buffer }> {
  const header = await receiveBytes(socket, 2);
  let length = header.readUInt8(1) & 0x7f;
  if (length === 126) {
    length = (await receiveBytes(socket, 2)).readUInt16BE();
  } else if (length === 127) {
    length = Number((await receiveBytes(socket, 8)).readBigUInt64BE());
  }
  const mask = await receiveBytes(socket, 4);
  const masked = await receiveBytes(socket, length);
  const payload = Buffer.from(masked.map((byte, index) => byte ^ mask.readUInt8(index % 4)));
  return { opcode: header.readUInt8(0) & 0x0f, payload };
}

async function receiveBytes(socket: Duplex, count: number): Promise<Buffer> {
  let bytes: unknown = socket.read(count);
  while (bytes === null) {
    await once(socket, "readable");
    bytes = socket.read(count);
  }
  assert(Buffer.isBuffer(bytes));
  return bytes;
}

async function receiveMessage(socket: Duplex): Promise<unknown> {
  const { opcode, payload } = await receiveFrame(socket);
  assert.equal(opcode, TEXT, `The client sent no message, but a frame with opcode ${opcode}`);
  return JSON.parse(payload.toString());
}

async function confirmRegistration(socket: Duplex): Promise<unknown> {
  sendFrame(socket, TEXT, REGISTERED);
  sendFrame(socket, PING, "?");
  const message = await receiveMessage(socket);
  assert.equal((await receiveFrame(socket)).opcode, PONG, "The client sent a second message");
  return message;
}

/** A client reads in order, so anything it sent about an earlier frame arrives before its answer to this ping. */
async function assertNothingSent(socket: Duplex): Promise<void> {
  sendFrame(socket, PING, "?");
  assert.equal((await receiveFrame(socket)).opcode, PONG);
}
