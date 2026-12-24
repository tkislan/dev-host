import { Repository } from "@napi-rs/simple-git";
import { Container, ContainerModule } from "inversify";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { text } from "node:stream/consumers";
import { afterEach, beforeEach, mock, test, type TestContext } from "node:test";
import { setImmediate as nextTurn, setTimeout as delay } from "node:timers/promises";
import { startServices, type IRunningServices } from "../src/common/start-services.ts";
import { IHostService, ILogger } from "../src/common/types.ts";
import { createConnectionModule } from "../src/connection/service-registry.ts";
import {
  IAppChannel,
  IConnectionOptions,
  IRegisteredService,
  IRegisteredServicesFactory,
} from "../src/connection/types.ts";
import { createContainer } from "../src/container.ts";
import type { GitStatus, HostNotification } from "../src/protocol/host-notification.schema.d.ts";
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
const CLOSE = 0x8;
const PING = 0x9;
const PONG = 0xa;

const REGISTERED = JSON.stringify({ jsonrpc: "2.0", method: "registered" });
const REGISTRATION = { name: "build-box", hostname: "ip-10-0-0-1" };
const REGISTER = { jsonrpc: "2.0", method: "register", params: REGISTRATION };

const SENT_AT_START = gitStatusMessage({ head: "unborn" });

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
  "runs new services for each registration, and registers again after a refusal and a close",
  TIMEOUT,
  async (t) => {
    const logger = fakeLogger();
    const handshakes = t.mock.fn();
    server.on("upgrade", handshakes);
    const { create, dispose, registeredModule } = fakeRegisteredService();
    const registrationTimeoutMs = 500;
    const services = startConnection(logger, registeredModule, registrationTimeoutMs);
    t.after(() => services.dispose());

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

    sendFrame(third.socket, TEXT, "not JSON");
    sendFrame(third.socket, TEXT, JSON.stringify({ method: "registered" }));
    await assertNothingSent(third.socket);
    assert.equal(logger.info.mock.callCount(), 0);
    assert.equal(create.mock.callCount(), 0);

    assert.deepEqual(await confirmRegistration(third.socket), SENT_AT_START);
    assert.deepEqual(logger.info.mock.calls[0]?.arguments, ["Connected as build-box"]);
    await delay(registrationTimeoutMs + 100);

    sendFrame(third.socket, TEXT, REGISTERED);
    await assertNothingSent(third.socket);
    create.mock.calls[0]?.arguments[0].send(gitStatusMessage(null));
    assert.deepEqual(await receiveMessage(third.socket), gitStatusMessage(null));
    await assertNothingSent(third.socket);
    assert.equal(logger.info.mock.callCount(), 1);

    assert.equal(dispose.mock.callCount(), 0);
    third.socket.destroy();
    const fourth = await nextHandshake();
    assert.equal(dispose.mock.callCount(), 1);
    accept(fourth);
    assert.deepEqual(await receiveMessage(fourth.socket), REGISTER);
    assert.deepEqual(await confirmRegistration(fourth.socket), SENT_AT_START);

    const disposed = Promise.withResolvers<void>();
    logger.error.mock.mockImplementationOnce(() => disposed.resolve(services.dispose()));
    fourth.socket.destroy();
    await disposed.promise;
    assert.equal(create.mock.callCount(), 2);
    assert.equal(dispose.mock.callCount(), 2);
  },
);

await test(
  "gives up on a connection that isn't confirmed in time, without waiting for the server",
  TIMEOUT,
  async (t) => {
    const logger = fakeLogger();
    const { registeredModule } = fakeRegisteredService();
    const services = startConnection(logger, registeredModule, 500);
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

await test("waits for the registered services to end when the host stops", TIMEOUT, async (t) => {
  let ended = false;
  const { dispose, registeredModule } = fakeRegisteredService();
  dispose.mock.mockImplementation(async () => {
    await nextTurn();
    ended = true;
  });
  const services = startConnection(fakeLogger(), registeredModule, 10_000);
  t.after(() => services.dispose());
  const handshake = await nextHandshake();
  accept(handshake);
  await receiveMessage(handshake.socket);
  await confirmRegistration(handshake.socket);

  const stopped = services.dispose();
  assert.equal((await receiveFrame(handshake.socket)).opcode, CLOSE);
  handshake.socket.end();
  await stopped;

  assert.equal(ended, true);
});

await test("reports the git status to the app on the connection of each registration", async (t) => {
  const container = createContainer({
    logger: fakeLogger(),
    gitStatus: { directory: temporaryDirectory(t) },
    connection: connectionOptions(10_000),
  });
  const registeredServices = container.get<IRegisteredServicesFactory>(IRegisteredServicesFactory);

  for (const send of [mock.fn<IAppChannel["send"]>(), mock.fn<IAppChannel["send"]>()]) {
    await registeredServices.create({ send }).dispose();
    assert.deepEqual(send.mock.calls[0]?.arguments, [gitStatusMessage(null)]);
  }
});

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
  "sends the checkout's git status, and exits with code 0 after SIGTERM",
  TIMEOUT,
  async (t) => {
    const directory = temporaryDirectory(t);
    Repository.init(directory);
    const { host, socket } = await startHost(t, directory);
    const output = text(host.stdout);
    assert.deepEqual(await confirmRegistration(socket), gitStatusMessage({ head: "unborn" }));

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

function fakeRegisteredService() {
  const dispose = mock.fn<IRegisteredService["dispose"]>();
  const create = mock.fn((app: IAppChannel): IRegisteredService => ({
    activate: () => app.send(SENT_AT_START),
    dispose,
  }));
  const registeredModule = new ContainerModule(({ bind }) => {
    bind<IRegisteredService>(IRegisteredService).toResolvedValue(create, [IAppChannel]);
  });
  return { create, dispose, registeredModule };
}

function startConnection(
  logger: ILogger,
  registeredModule: ContainerModule,
  registrationTimeoutMs: number,
): IRunningServices {
  const container = new Container({ defaultScope: "Singleton" });
  container.bind<ILogger>(ILogger).toConstantValue(logger);
  container
    .bind<IConnectionOptions>(IConnectionOptions)
    .toConstantValue(connectionOptions(registrationTimeoutMs));
  container.load(createConnectionModule(container, [registeredModule]));
  return startServices(container, IHostService);
}

function connectionOptions(registrationTimeoutMs: number): IConnectionOptions {
  return {
    url: new URL(url),
    apiKey: "key-1",
    registration: REGISTRATION,
    registrationTimeoutMs,
    retryDelayMs: 10,
  };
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
