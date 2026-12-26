import { Repository } from "@napi-rs/simple-git";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
import { FailedOperation, IAppConnection, type IFilesHandler } from "../src/connection/types.ts";
import { FileService } from "../src/files/file-service.ts";
import type { GitStatus, HostNotification } from "../src/protocol/host-notification.schema.d.ts";
import type { HostResponse } from "../src/protocol/host-response.schema.d.ts";
import { createConnectionContainer, REGISTRATION } from "./connection-container.ts";
import { fakeFilesHandler } from "./fake-files-handler.ts";
import { fakeLogger } from "./fake-logger.ts";
import { fakeSessionsHandler } from "./fake-sessions-handler.ts";
import { createPiEnvironment } from "./pi-agent-directory.ts";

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
    const { connection, services } = startConnection(
      logger,
      registrationTimeoutMs,
      fakeFilesHandler(),
    );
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
    const { services } = startConnection(logger, 500, fakeFilesHandler());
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
  "answers with the reason of a failed call, with -32601 for a call it can't carry out, and not at all without a usable id or to a binary message",
  TIMEOUT,
  async (t) => {
    const { socket } = await startRegistered(
      t,
      fakeFilesHandler({
        readFile: async () => {
          throw new FailedOperation("notFound", "There is no such file");
        },
      }),
    );

    sendCall(socket, LARGEST_ID, "readFile", { path: "missing" });
    assert.deepEqual(await receiveMessage(socket), {
      jsonrpc: "2.0",
      id: LARGEST_ID,
      error: { code: 1, message: "There is no such file", data: "notFound" },
    });
    sendCall(socket, LARGEST_ID + 1, "readFile", { path: "missing" });
    const binary = { jsonrpc: "2.0", id: 1, method: "readFile", params: { path: "missing" } };
    sendFrame(socket, BINARY, JSON.stringify(binary));
    sendFrame(socket, TEXT, "null");
    sendCall(socket, 2, "renameFile", { path: "a" });
    assert.deepEqual(await receiveError(socket), { id: 2, code: -32601, data: undefined });
    sendCall(socket, 3, "writeFile", { path: "without-content" });
    assert.deepEqual(await receiveError(socket), { id: 3, code: -32601, data: undefined });
    await assertNothingSent(socket);
  },
);

await test("takes and gives a file of 2 MiB in one message each", TIMEOUT, async (t) => {
  const path = join(temporaryDirectory(t), "file");
  const { socket } = await startRegistered(t, new FileService());
  const content = Buffer.alloc(2_097_152, 0xff).toString("base64");

  sendCall(socket, 1, "writeFile", { path, content });
  assert.deepEqual(await receiveMessage(socket), { jsonrpc: "2.0", id: 1, result: null });
  sendCall(socket, 2, "readFile", { path });
  assert.deepEqual(await receiveMessage(socket), { jsonrpc: "2.0", id: 2, result: { content } });
});

await test("carries out each call with the function of its own name", TIMEOUT, async (t) => {
  const folder = join(temporaryDirectory(t), "folder");
  const file = join(folder, "file");
  const { socket } = await startRegistered(t, new FileService());

  sendCall(socket, 1, "createDirectory", { path: folder, recursive: false });
  assert.deepEqual(await receiveMessage(socket), { jsonrpc: "2.0", id: 1, result: null });
  sendCall(socket, 2, "writeFile", { path: file, content: "dGV4dA==" });
  assert.deepEqual(await receiveMessage(socket), { jsonrpc: "2.0", id: 2, result: null });
  sendCall(socket, 3, "listDirectory", { path: folder });
  assert.deepEqual(await receiveMessage(socket), {
    jsonrpc: "2.0",
    id: 3,
    result: { entries: [{ name: "file", type: "file" }] },
  });
  sendCall(socket, 4, "readFile", { path: file });
  assert.deepEqual(await receiveMessage(socket), {
    jsonrpc: "2.0",
    id: 4,
    result: { content: "dGV4dA==" },
  });
  sendCall(socket, 5, "deleteFile", { path: file });
  assert.deepEqual(await receiveMessage(socket), { jsonrpc: "2.0", id: 5, result: null });
  sendCall(socket, 6, "deleteDirectory", { path: folder, recursive: false });
  assert.deepEqual(await receiveMessage(socket), { jsonrpc: "2.0", id: 6, result: null });
  assert(!existsSync(folder));
});

await test("answers tooLarge instead of an answer above 4 MiB", TIMEOUT, async (t) => {
  const { socket } = await startRegistered(
    t,
    fakeFilesHandler({
      listDirectory: async () => ({
        entries: [{ name: "é".repeat(2_097_152), type: "file" }],
      }),
    }),
  );

  sendCall(socket, 1, "listDirectory", { path: "huge" });

  assert.deepEqual(await receiveError(socket), { id: 1, code: 1, data: "tooLarge" });
  await assertNothingSent(socket);
});

await test("replaces half of an emoji, which the app can't parse", TIMEOUT, async (t) => {
  const { socket } = await startRegistered(
    t,
    fakeFilesHandler({
      listDirectory: async () => ({ entries: [{ name: "a\ud83d", type: "file" }] }),
    }),
  );

  sendCall(socket, 1, "listDirectory", { path: "." });

  assert.deepEqual(await receiveMessage(socket), {
    jsonrpc: "2.0",
    id: 1,
    result: { entries: [{ name: "a\ufffd", type: "file" }] },
  });
});

await test(
  "drops the answer of a handler that finishes after its connection has ended",
  TIMEOUT,
  async (t) => {
    const started = Promise.withResolvers<void>();
    const finished = Promise.withResolvers<null>();
    t.after(() => finished.resolve(null));
    const { socket } = await startRegistered(
      t,
      fakeFilesHandler({
        deleteFile: async ({ path }) => {
          if (path !== "slow") {
            return null;
          }
          started.resolve();
          return finished.promise;
        },
      }),
    );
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
  "ends the host with exit code 1 when a handler throws an error that isn't a FailedOperation",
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

await test(
  "runs a session in the folder it was started in, and reads and lists it",
  TIMEOUT,
  async (t) => {
    const directory = temporaryDirectory(t);
    const environment = createPiEnvironment(temporaryDirectory(t));
    const { socket } = await startHost(t, directory, "info", environment);
    await confirmRegistration(socket);

    sendCall(socket, 1, "startSession", { prompt: "run pwd" });
    const started = await receiveResult(socket);
    assert("id" in started);
    const { id } = started;
    let transcript = await readSession(socket, id);
    while (transcript.running) {
      await delay(10);
      transcript = await readSession(socket, id);
    }
    const output = transcript.entries.find((entry) => entry.type === "toolResult");
    assert.equal(output?.text, `${directory}\n`);

    sendCall(socket, 3, "listSessions");
    const listed = await receiveResult(socket);
    assert("sessions" in listed);
    assert.deepEqual(
      listed.sessions.map(({ modifiedAt: _modifiedAt, ...session }) => session),
      [{ id, title: "run pwd", running: false }],
    );
  },
);

await test("ends the command of a running session when its terminal closes", TIMEOUT, async (t) => {
  const directory = temporaryDirectory(t);
  const environment = createPiEnvironment(temporaryDirectory(t));
  const { host, socket } = await startHost(t, directory, "info", environment);
  await confirmRegistration(socket);
  sendCall(socket, 1, "startSession", { prompt: "run touch started; sleep 1; touch survived" });
  await receiveResult(socket);
  while (!existsSync(join(directory, "started"))) {
    await delay(10);
  }

  host.kill("SIGHUP");
  assert.equal((await receiveFrame(socket)).opcode, CLOSE);
  socket.end();
  assert.deepEqual(await once(host, "exit"), [0, null]);

  await delay(1_200);
  assert(!existsSync(join(directory, "survived")));
});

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
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "dev-host-")));
  t.after(() => rmSync(directory, { recursive: true }));
  return directory;
}

async function startHost(
  t: TestContext,
  directory: string,
  logLevel = "info",
  environment: NodeJS.ProcessEnv = {},
) {
  const keyFile = join(directory, "api-key");
  writeFileSync(keyFile, "key-1");
  const host = spawn(process.execPath, [join(import.meta.dirname, "../src/main.ts")], {
    cwd: directory,
    env: {
      ...environment,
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

function startConnection(logger: ILogger, registrationTimeoutMs: number, files: IFilesHandler) {
  const container = createConnectionContainer(
    url,
    logger,
    registrationTimeoutMs,
    files,
    fakeSessionsHandler(),
  );
  const connection = container.get<IAppConnection>(IAppConnection);
  return { connection, services: startServices(container, IHostService) };
}

async function startRegistered(t: TestContext, files: IFilesHandler) {
  const { services } = startConnection(fakeLogger(), 5_000, files);
  t.after(() => services.dispose(), TIMEOUT);
  return { socket: await nextRegistration() };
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

function sendFrame(socket: Duplex, opcode: number, payload: string): void {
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

function sendCall(socket: Duplex, id: number, method: string, params?: object): void {
  sendFrame(socket, TEXT, JSON.stringify({ jsonrpc: "2.0", id, method, params }));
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

async function receiveResult(socket: Duplex) {
  const message = await receiveMessage(socket);
  assert(isHostResponse(message) && "result" in message, "The client sent no result");
  assert(message.result !== null);
  return message.result;
}

async function readSession(socket: Duplex, id: string) {
  sendCall(socket, 2, "readSession", { id });
  const transcript = await receiveResult(socket);
  assert("running" in transcript);
  return transcript;
}

async function confirmRegistration(socket: Duplex): Promise<unknown> {
  sendFrame(socket, TEXT, REGISTERED);
  sendFrame(socket, PING, "?");
  const message = await receiveMessage(socket);
  assert.equal((await receiveFrame(socket)).opcode, PONG, "The client sent a second message");
  return message;
}

async function assertNothingSent(socket: Duplex): Promise<void> {
  // A pong can overtake what an earlier frame makes the client send a microtask later, but a second pong can't.
  for (let ping = 0; ping < 2; ping += 1) {
    sendFrame(socket, PING, "?");
    assert.equal((await receiveFrame(socket)).opcode, PONG);
  }
}
