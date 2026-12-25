import { Repository } from "@napi-rs/simple-git";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { text } from "node:stream/consumers";
import { afterEach, beforeEach, test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Compile } from "typebox/compile";
import hostResponseSchema from "../protocol/host-response.schema.json" with { type: "json" };
import { startServices } from "../src/common/start-services.ts";
import { IHostService, ILogger } from "../src/common/types.ts";
import { CallError, IAppConnection, type CallHandler } from "../src/connection/types.ts";
import type { GitStatus, HostNotification } from "../src/protocol/host-notification.schema.d.ts";
import type { HostResponse } from "../src/protocol/host-response.schema.d.ts";
import { createConnectionContainer, REGISTRATION } from "./connection-container.ts";
import { fakeLogger } from "./fake-logger.ts";

const NAME_TAKEN = Buffer.from("name is taken");
const NAME_TAKEN_CLOSE_FRAME = Buffer.from([
  0x88,
  2 + NAME_TAKEN.length,
  1008 >> 8,
  1008 & 0xff,
  ...NAME_TAKEN,
]);

const TEXT = 0x1;
const BINARY = 0x2;
const CLOSE = 0x8;
const PING = 0x9;
const PONG = 0xa;

const REGISTERED = JSON.stringify({ jsonrpc: "2.0", method: "registered" });
const REGISTER = { jsonrpc: "2.0", method: "register", params: REGISTRATION };

const TIMEOUT = { timeout: 10_000 };
const LARGEST_ID = 4_294_967_295;

const responseValidator = Compile(hostResponseSchema);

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
  "announces each registration, sends only while registered, and registers again after a refusal and a close",
  TIMEOUT,
  async (t) => {
    const logger = fakeLogger();
    const handshakes = t.mock.fn();
    server.on("upgrade", handshakes);
    const registrationTimeoutMs = 500;
    const { connection, services } = startConnection(logger, registrationTimeoutMs);
    t.after(() => services.dispose());
    const unborn = gitStatusMessage({ head: "unborn" });
    const registered = t.mock.fn(() => connection.send(unborn));
    connection.events.on("registered", registered);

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
    assert.match(logger.error.mock.calls[1]?.arguments[0] ?? "", /name is taken/);

    connection.send(gitStatusMessage(null));
    sendFrame(third.socket, TEXT, "not JSON");
    sendFrame(third.socket, TEXT, JSON.stringify({ method: "registered" }));
    await assertNothingSent(third.socket);
    assert.equal(logger.info.mock.callCount(), 0);

    assert.deepEqual(await confirmRegistration(third.socket), unborn);
    assert.deepEqual(logger.info.mock.calls[0]?.arguments, ["Connected as build-box"]);
    await delay(registrationTimeoutMs + 100);

    sendFrame(third.socket, TEXT, REGISTERED);
    await assertNothingSent(third.socket);
    connection.send(gitStatusMessage(null));
    assert.deepEqual(await receiveMessage(third.socket), gitStatusMessage(null));
    await assertNothingSent(third.socket);
    assert.equal(logger.info.mock.callCount(), 1);

    third.socket.destroy();
    const fourth = await nextHandshake();
    connection.send(gitStatusMessage(null));
    accept(fourth);
    assert.deepEqual(await receiveMessage(fourth.socket), REGISTER);
    assert.deepEqual(await confirmRegistration(fourth.socket), unborn);

    const disposed = Promise.withResolvers<void>();
    logger.error.mock.mockImplementationOnce(() => disposed.resolve(services.dispose()));
    fourth.socket.destroy();
    await disposed.promise;
    assert.equal(registered.mock.callCount(), 2);
  },
);

await test(
  "gives up on a connection that isn't confirmed in time, without waiting for the server",
  TIMEOUT,
  async (t) => {
    const logger = fakeLogger();
    const { services } = startConnection(logger, 500);
    t.after(() => services.dispose());

    await nextHandshake();
    const unconfirmed = await nextHandshake();
    accept(unconfirmed);
    assert.deepEqual(await receiveMessage(unconfirmed.socket), REGISTER);
    await nextHandshake();

    assert.equal((await receiveFrame(unconfirmed.socket)).opcode, CLOSE);
    assert.match(
      logger.error.mock.calls[0]?.arguments[0] ?? "",
      /didn't confirm the registration within 0\.5 seconds/,
    );
    assert.match(
      logger.error.mock.calls[1]?.arguments[0] ?? "",
      /didn't confirm the registration within 0\.5 seconds/,
    );

    await services.dispose();
  },
);

await test(
  "puts together the content of each call from pieces between those of another, and ignores a frame that belongs to no call",
  TIMEOUT,
  async (t) => {
    const { connection, socket } = await startRegistered(t);
    const write = t.mock.fn<CallHandler<"writeFile">>(async () => null);
    connection.handle("writeFile", write);
    const first = randomBytes(2 * 65_536 + 1);
    const second = randomBytes(65_536 + 3);

    sendCall(socket, 1, "writeFile", { path: "first", contentSize: first.length });
    sendCall(socket, LARGEST_ID, "writeFile", { path: "second", contentSize: second.length });
    sendPiece(socket, 1, first.subarray(0, 65_536));
    sendPiece(socket, LARGEST_ID, second.subarray(0, 65_536));
    sendPiece(socket, 1, first.subarray(65_536, 131_072));
    sendPiece(socket, LARGEST_ID, second.subarray(65_536));
    sendPiece(socket, 1, first.subarray(131_072));

    assert.deepEqual(await receiveMessage(socket), {
      jsonrpc: "2.0",
      id: LARGEST_ID,
      result: null,
    });
    assert.deepEqual(await receiveMessage(socket), { jsonrpc: "2.0", id: 1, result: null });
    sendPiece(socket, 1, Buffer.from("for a finished call"));
    sendFrame(socket, BINARY, "abc");
    await assertNothingSent(socket);
    const contents = new Map(
      write.mock.calls.map(({ arguments: [params, content] }) => [params.path, content]),
    );
    assert.equal(write.mock.callCount(), 2);
    assert(contents.get("first")?.equals(first), "The first content differs");
    assert(contents.get("second")?.equals(second), "The second content differs");
  },
);

await test(
  "sends the content of each answer in pieces of at most 64 KiB, between those of another",
  TIMEOUT,
  async (t) => {
    const { connection, socket } = await startRegistered(t);
    const first = randomBytes(16 * 65_536 + 1);
    const second = randomBytes(16 * 65_536 + 2);
    const contents = new Map([
      ["first", first],
      ["second", second],
    ]);
    connection.handle("readFile", async ({ path }) => contents.get(path) ?? Buffer.alloc(0));

    sendCall(socket, 1, "readFile", { path: "first" });
    sendCall(socket, LARGEST_ID, "readFile", { path: "second" });
    sendCall(socket, 3, "readFile", { path: "empty" });
    const answers: unknown[] = [];
    const pieces: { id: number; content: Buffer }[] = [];
    let missing = first.length + second.length;
    while (missing > 0) {
      const { opcode, payload } = await receiveFrame(socket);
      if (opcode === TEXT) {
        answers.push(JSON.parse(payload.toString()));
      } else {
        assert.equal(opcode, BINARY);
        assert(payload.length <= 4 + 65_536, `A frame of ${payload.length} bytes`);
        pieces.push({ id: payload.readUInt32BE(), content: payload.subarray(4) });
        missing -= payload.length - 4;
      }
    }

    assert.deepEqual(answers, [
      { jsonrpc: "2.0", id: 1, result: { contentSize: first.length } },
      { jsonrpc: "2.0", id: LARGEST_ID, result: { contentSize: second.length } },
      { jsonrpc: "2.0", id: 3, result: { contentSize: 0 } },
    ]);
    assert(contentOf(pieces, 1).equals(first), "The first content differs");
    assert(contentOf(pieces, LARGEST_ID).equals(second), "The second content differs");
    const ids = pieces.map(({ id }) => id);
    assert(!ids.includes(3), "The empty content has a frame");
    assert(
      ids.indexOf(LARGEST_ID) < ids.lastIndexOf(1),
      `The answers didn't take turns: ${ids.join()}`,
    );
    await assertNothingSent(socket);
  },
);

await test("takes empty content without waiting for a binary frame", TIMEOUT, async (t) => {
  const { connection, socket } = await startRegistered(t);
  const write = t.mock.fn<CallHandler<"writeFile">>(async () => null);
  connection.handle("writeFile", write);

  sendCall(socket, 1, "writeFile", { path: "empty", contentSize: 0 });

  assert.deepEqual(await receiveMessage(socket), { jsonrpc: "2.0", id: 1, result: null });
  assert.deepEqual(write.mock.calls[0]?.arguments, [
    { path: "empty", contentSize: 0 },
    Buffer.alloc(0),
  ]);
});

await test(
  "answers with the reason of a failed call, with -32601 for a call it can't carry out, and not at all without a usable id",
  TIMEOUT,
  async (t) => {
    const { connection, socket } = await startRegistered(t);
    connection.handle("readFile", async () => {
      throw new CallError("notFound", "There is no such file");
    });

    sendCall(socket, 1, "readFile", { path: "missing" });
    assert.deepEqual(await receiveMessage(socket), {
      jsonrpc: "2.0",
      id: 1,
      error: { code: 1, message: "There is no such file", data: "notFound" },
    });
    // This `id` doesn't fit the 4 bytes of a content frame, so the call gets no answer.
    sendCall(socket, 4_294_967_296, "readFile", { path: "missing" });
    sendFrame(socket, TEXT, "null");
    sendCall(socket, 2, "renameFile", { path: "a" });
    assert.deepEqual(await receiveError(socket), { id: 2, code: -32601, data: undefined });
    sendCall(socket, 3, "writeFile", { path: "without-a-size" });
    assert.deepEqual(await receiveError(socket), { id: 3, code: -32601, data: undefined });
    sendCall(socket, 4, "deleteFile", { path: "without-a-handler" });
    assert.deepEqual(await receiveError(socket), { id: 4, code: -32601, data: undefined });
  },
);

await test(
  "takes content of up to 5 MiB, and runs no handler for more, or for more than a call announced",
  TIMEOUT,
  async (t) => {
    const { connection, socket } = await startRegistered(t);
    const write = t.mock.fn<CallHandler<"writeFile">>(async () => null);
    connection.handle("writeFile", write);

    sendCall(socket, 1, "writeFile", { path: "too-large", contentSize: 5_242_881 });
    assert.deepEqual(await receiveError(socket), { id: 1, code: 1, data: "tooLarge" });
    sendCall(socket, 2, "writeFile", { path: "longer-than-announced", contentSize: 3 });
    sendPiece(socket, 2, Buffer.from("ab"));
    sendPiece(socket, 2, Buffer.from("cd"));
    sendPiece(socket, 2, Buffer.from("e"));
    assert.deepEqual(await receiveError(socket), { id: 2, code: 1, data: "other" });
    sendCall(socket, 3, "writeFile", { path: "largest", contentSize: 5_242_880 });
    for (let piece = 0; piece < 80; piece += 1) {
      sendPiece(socket, 3, Buffer.alloc(65_536));
    }
    assert.deepEqual(await receiveMessage(socket), { jsonrpc: "2.0", id: 3, result: null });

    assert.equal(write.mock.callCount(), 1);
    assert.equal(write.mock.calls[0]?.arguments[1].length, 5_242_880);
  },
);

await test("answers tooLarge instead of a text message above 5 MiB", TIMEOUT, async (t) => {
  const { connection, socket } = await startRegistered(t);
  connection.handle("listDirectory", async () => ({
    entries: [{ name: "é".repeat(2_621_440), type: "file" }],
  }));

  sendCall(socket, 1, "listDirectory", { path: "huge" });

  assert.deepEqual(await receiveError(socket), { id: 1, code: 1, data: "tooLarge" });
});

await test("drops half-received content with its connection", TIMEOUT, async (t) => {
  const { connection, socket } = await startRegistered(t);
  const write = t.mock.fn<CallHandler<"writeFile">>(async () => null);
  connection.handle("writeFile", write);
  sendCall(socket, 1, "writeFile", { path: "cut-off", contentSize: 4 });
  sendPiece(socket, 1, Buffer.from("ab"));
  await assertNothingSent(socket);

  socket.destroy();
  const next = await nextRegistration();
  sendPiece(next, 1, Buffer.from("cd"));
  sendCall(next, 2, "writeFile", { path: "whole", contentSize: 2 });
  sendPiece(next, 2, Buffer.from("ef"));

  assert.deepEqual(await receiveMessage(next), { jsonrpc: "2.0", id: 2, result: null });
  assert.equal(write.mock.callCount(), 1);
});

await test(
  "drops the answer of a handler that finishes after its connection has ended",
  TIMEOUT,
  async (t) => {
    const started = Promise.withResolvers<void>();
    const finished = Promise.withResolvers<null>();
    t.after(() => finished.resolve(null));
    const { connection, socket } = await startRegistered(t);
    connection.handle("deleteFile", async ({ path }) => {
      if (path !== "slow") {
        return null;
      }
      started.resolve();
      return finished.promise;
    });
    sendCall(socket, 1, "deleteFile", { path: "slow" });
    await started.promise;

    socket.destroy();
    const next = await nextRegistration();
    await assertNothingSent(next);
    finished.resolve(null);
    sendCall(next, 2, "deleteFile", { path: "quick" });

    assert.deepEqual(await receiveMessage(next), { jsonrpc: "2.0", id: 2, result: null });
    await assertNothingSent(next);
  },
);

await test(
  "ends the host with exit code 1 when a handler throws an error that isn't a CallError",
  TIMEOUT,
  async (t) => {
    const script = join(import.meta.dirname, "start-failing-handler.ts");
    const host = spawn(process.execPath, [script, url], { stdio: "ignore" });
    t.after(() => host.kill("SIGKILL"));
    const socket = await nextRegistration();

    sendCall(socket, 1, "deleteFile", { path: "a" });

    assert.deepEqual(await once(host, "exit", { signal: AbortSignal.timeout(5_000) }), [1, null]);
  },
);

await test(
  "logs only from the level it is given, and exits with code 0 after SIGINT though the server never answers the close",
  TIMEOUT,
  async (t) => {
    const { host, socket } = await startHost(t, temporaryDirectory(t), "error");
    const output = text(host.stdout);
    assert.deepEqual(await confirmRegistration(socket), gitStatusMessage(null));

    host.kill("SIGINT");
    assert.equal((await receiveFrame(socket)).opcode, CLOSE);
    // Only a host that still waits for the server's close can answer.
    await assertNothingSent(socket);
    assert.deepEqual(await once(host, "exit"), [0, null]);
    assert.match(await output, /^\{.+"level":"error","message":"Git status of .+NotFound.+\}\n$/);
  },
);

await test(
  "sends the checkout's git status, lists the folder it was started in, and exits with code 0 after SIGTERM",
  TIMEOUT,
  async (t) => {
    const directory = temporaryDirectory(t);
    Repository.init(directory);
    const { host, socket } = await startHost(t, directory);
    const output = text(host.stdout);
    assert.deepEqual(await confirmRegistration(socket), gitStatusMessage({ head: "unborn" }));
    sendCall(socket, 1, "listDirectory", { path: "." });
    assert.deepEqual(await receiveMessage(socket), {
      jsonrpc: "2.0",
      id: 1,
      result: {
        entries: [
          { name: ".git", type: "directory" },
          { name: "api-key", type: "file" },
        ],
      },
    });

    host.kill("SIGTERM");
    assert.equal((await receiveFrame(socket)).opcode, CLOSE);
    socket.end();
    assert.deepEqual(await once(host, "exit"), [0, null]);
    assert.match(await output, /^\{.+"level":"info","message":"Connected as .+\}\n$/);
  },
);

await test("stays connected when the reader of its output goes away", TIMEOUT, async (t) => {
  const { host, socket } = await startHost(t, temporaryDirectory(t));

  host.stdout.destroy();
  assert.deepEqual(await confirmRegistration(socket), gitStatusMessage(null));

  host.kill("SIGTERM");
  assert.equal((await receiveFrame(socket)).opcode, CLOSE);
  socket.end();
  assert.deepEqual(await once(host, "exit"), [0, null]);
});

function temporaryDirectory(t: TestContext): string {
  const directory = mkdtempSync(join(tmpdir(), "dev-host-"));
  t.after(() => rmSync(directory, { recursive: true }));
  return directory;
}

async function startHost(t: TestContext, directory: string, logLevel = "info") {
  const keyFile = join(directory, "api-key");
  writeFileSync(keyFile, "key-1");
  const host = spawn(process.execPath, [join(import.meta.dirname, "../src/main.ts")], {
    cwd: directory,
    env: {
      MISSION_CONTROL_URL: url,
      MISSION_CONTROL_API_KEY_FILE: keyFile,
      DEV_HOST_LOG_LEVEL: logLevel,
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  t.after(() => host.kill("SIGKILL"));
  const handshake = await nextHandshake();
  accept(handshake);
  await receiveMessage(handshake.socket);
  return { host, socket: handshake.socket };
}

function startConnection(logger: ILogger, registrationTimeoutMs: number) {
  const container = createConnectionContainer(url, logger, registrationTimeoutMs);
  const connection = container.get<IAppConnection>(IAppConnection);
  return { connection, services: startServices(container, IHostService) };
}

async function startRegistered(t: TestContext) {
  const { connection, services } = startConnection(fakeLogger(), 5_000);
  t.after(() => services.dispose());
  return { connection, socket: await nextRegistration() };
}

async function nextRegistration(): Promise<Duplex> {
  const handshake = await nextHandshake();
  accept(handshake);
  await receiveMessage(handshake.socket);
  sendFrame(handshake.socket, TEXT, REGISTERED);
  return handshake.socket;
}

function gitStatusMessage(status: GitStatus | null): HostNotification {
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

function sendFrame(socket: Duplex, opcode: number, payload: string | Buffer): void {
  const data = Buffer.from(payload);
  socket.write(Buffer.concat([frameHeader(opcode, data.length), data]));
}

function frameHeader(opcode: number, length: number): Buffer {
  if (length < 126) {
    return Buffer.from([0x80 | opcode, length]);
  }
  const long = length > 0xffff;
  const header = Buffer.alloc(long ? 10 : 4);
  header.writeUInt8(0x80 | opcode, 0);
  header.writeUInt8(long ? 127 : 126, 1);
  if (long) {
    header.writeBigUInt64BE(BigInt(length), 2);
  } else {
    header.writeUInt16BE(length, 2);
  }
  return header;
}

function sendCall(socket: Duplex, id: number, method: string, params: object): void {
  sendFrame(socket, TEXT, JSON.stringify({ jsonrpc: "2.0", id, method, params }));
}

function sendPiece(socket: Duplex, id: number, content: Buffer): void {
  const header = Buffer.alloc(4);
  header.writeUInt32BE(id);
  sendFrame(socket, BINARY, Buffer.concat([header, content]));
}

function contentOf(pieces: { id: number; content: Buffer }[], id: number): Buffer {
  return Buffer.concat(pieces.filter((piece) => piece.id === id).map((piece) => piece.content));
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
  const parts: Buffer[] = [];
  let missing = count;
  while (missing > 0) {
    // `read()` gives `null` if asked for more than has arrived, and retrying on `readable` then starves the socket.
    const part: unknown = socket.read(Math.min(missing, socket.readableLength));
    if (part === null) {
      await once(socket, "readable");
    } else {
      assert(Buffer.isBuffer(part));
      parts.push(part);
      missing -= part.length;
    }
  }
  return Buffer.concat(parts);
}

async function receiveMessage(socket: Duplex): Promise<unknown> {
  const { opcode, payload } = await receiveFrame(socket);
  assert.equal(opcode, TEXT, `The client sent no message, but a frame with opcode ${opcode}`);
  return JSON.parse(payload.toString());
}

function isHostResponse(message: unknown): message is HostResponse {
  return responseValidator.Check(message);
}

async function receiveError(socket: Duplex) {
  const message = await receiveMessage(socket);
  assert(isHostResponse(message) && "error" in message, "The client sent no error");
  const { code, data } = message.error;
  return { id: message.id, code, data };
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
