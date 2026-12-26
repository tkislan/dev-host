import { Repository } from "@napi-rs/simple-git";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { afterEach, beforeEach, test, type TestContext } from "node:test";
import {
  accept,
  assertNothingSent,
  CLOSE,
  confirmRegistration,
  gitStatusMessage,
  nextHandshake,
  receiveFrame,
  receiveMessage,
  sendCall,
  startFakeApp,
  type FakeApp,
} from "./connection/fake-app.ts";

const TIMEOUT = { timeout: 10_000 };
const MAIN = join(import.meta.dirname, "main.ts");

let app: FakeApp;

beforeEach(async () => {
  app = await startFakeApp();
});

afterEach(() => app.close());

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

await test("ends the host with exit code 1, and logs the invalid setting to stdout", () => {
  const { status, stdout } = spawnSync(process.execPath, [MAIN], { env: {}, encoding: "utf8" });

  assert.match(stdout, /MISSION_CONTROL_URL must be set/);
  assert.equal(status, 1);
});

function temporaryDirectory(t: TestContext): string {
  const directory = mkdtempSync(join(tmpdir(), "dev-host-"));
  t.after(() => rmSync(directory, { recursive: true }));
  return directory;
}

async function startHost(t: TestContext, directory: string, logLevel = "info") {
  const keyFile = join(directory, "api-key");
  writeFileSync(keyFile, "key-1");
  const host = spawn(process.execPath, [MAIN], {
    cwd: directory,
    env: {
      MISSION_CONTROL_URL: app.url,
      MISSION_CONTROL_API_KEY_FILE: keyFile,
      DEV_HOST_LOG_LEVEL: logLevel,
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  t.after(() => host.kill("SIGKILL"));
  const handshake = await nextHandshake(app.server);
  accept(handshake);
  await receiveMessage(handshake.socket);
  return { host, socket: handshake.socket };
}
