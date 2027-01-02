import assert from "node:assert/strict";
import { once } from "node:events";
import { afterEach, beforeEach, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fakeLogger } from "../common/fake-logger.ts";
import { startServices } from "../common/start-services.ts";
import type { ILogger } from "../common/types.ts";
import type { ServerNotification } from "../protocol/server-message.schema.d.ts";
import { createConnectionContainer, REGISTRATION } from "./connection-test-container.ts";
import {
  accept,
  assertNothingSent,
  CLOSE,
  confirmRegistration,
  gitStatusMessage,
  nextHandshake,
  receiveFrame,
  receiveMessage,
  REGISTERED,
  sendCall,
  sendFrame,
  sendNotification,
  startFakeApp,
  TEXT,
  type FakeApp,
} from "./fake-app.ts";
import { fakeFilesHandler } from "./fake-files-handler.ts";
import { fakeGitHandler } from "./fake-git-handler.ts";
import { fakeGitHubHandler } from "./fake-github-handler.ts";
import { fakeSessionsHandler } from "./fake-sessions-handler.ts";
import { IAppConnection } from "./types.ts";

const NAME_TAKEN = Buffer.from("name is taken");
const NAME_TAKEN_CLOSE_FRAME = Buffer.from([
  0x88,
  2 + NAME_TAKEN.length,
  1008 >> 8,
  1008 & 0xff,
  ...NAME_TAKEN,
]);

const REGISTER = { jsonrpc: "2.0", method: "register", params: REGISTRATION };

const TIMEOUT = { timeout: 10_000 };

let app: FakeApp;

beforeEach(async () => {
  app = await startFakeApp();
});

afterEach(() => app.close());

await test(
  "announces each registration, sends only while registered, and registers again after a refusal and a close",
  TIMEOUT,
  async (t) => {
    const logger = fakeLogger();
    const handshakes = t.mock.fn();
    app.server.on("upgrade", handshakes);
    const registrationTimeoutMs = 500;
    const { connection, services } = startConnection(logger, registrationTimeoutMs);
    t.after(() => services.dispose());
    const unborn = gitStatusMessage({ head: "unborn" });
    const registered = t.mock.fn(() => connection.send(unborn));
    connection.events.on("registered", registered);

    const refused = await nextHandshake(app.server);
    refused.socket.end("HTTP/1.1 503 Service Unavailable\r\n\r\n");

    const second = await nextHandshake(app.server);
    accept(second);
    assert.equal(second.request.url, "/api/hosts/connect");
    assert.equal(second.request.headers.authorization, "Bearer key-1");
    assert.deepEqual(await receiveMessage(second.socket), REGISTER);
    assert.equal(handshakes.mock.callCount(), 2);
    second.socket.end(NAME_TAKEN_CLOSE_FRAME);

    const third = await nextHandshake(app.server);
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
    const fourth = await nextHandshake(app.server);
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

    await nextHandshake(app.server);
    const unconfirmed = await nextHandshake(app.server);
    accept(unconfirmed);
    assert.deepEqual(await receiveMessage(unconfirmed.socket), REGISTER);
    await nextHandshake(app.server);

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
  "passes on the notifications that match the schema, tells them from calls by their type, and counts what is unsent",
  TIMEOUT,
  async (t) => {
    const { connection, services } = startConnection(fakeLogger(), 5_000);
    t.after(() => services.dispose());
    const registered = once(connection.events, "registered");
    const notified = t.mock.fn<(notification: ServerNotification) => void>();
    connection.events.on("notification", notified);
    const handshake = await nextHandshake(app.server);
    accept(handshake);
    const { socket } = handshake;
    assert.deepEqual(await receiveMessage(socket), REGISTER);
    sendFrame(socket, TEXT, REGISTERED);
    await registered;

    const params = { id: "a", columns: 80, rows: 24 };
    sendNotification(socket, "openTerminal", { ...params, columns: 0 });
    sendNotification(socket, "unknown", params);
    const notification = { type: "notification", jsonrpc: "2.0", method: "openTerminal", params };
    sendFrame(socket, TEXT, JSON.stringify({ ...notification, id: 1 }));
    await assertNothingSent(socket);
    sendCall(socket, 2, "openTerminal", params);
    assert.partialDeepStrictEqual(await receiveMessage(socket), { id: 2, error: { code: -32601 } });
    assert.deepEqual(
      notified.mock.calls.map((call) => call.arguments),
      [[{ ...notification, id: 1 }]],
    );

    assert.equal(connection.unsentBytes, 0);
    const data = "x".repeat(100_000);
    connection.send({ jsonrpc: "2.0", method: "terminalOutput", params: { id: "a", data } });
    assert(connection.unsentBytes > 100_000);
  },
);

function startConnection(logger: ILogger, registrationTimeoutMs: number) {
  const container = createConnectionContainer(
    app.url,
    logger,
    registrationTimeoutMs,
    fakeFilesHandler(),
    fakeSessionsHandler(),
    fakeGitHandler(),
    fakeGitHubHandler(),
  );
  const connection = container.get<IAppConnection>(IAppConnection);
  return { connection, services: startServices(container) };
}
