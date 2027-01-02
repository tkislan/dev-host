import { Repository } from "@napi-rs/simple-git";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { text } from "node:stream/consumers";
import { afterEach, beforeEach, test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Compile } from "typebox/compile";
import hostResponseSchema from "../protocol/host-response.schema.json" with { type: "json" };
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
  sendNotification,
  startFakeApp,
  type FakeApp,
} from "./connection/fake-app.ts";
import { git, GIT_ENVIRONMENT, write } from "./git/run-git.ts";
import type { HostResponse } from "./protocol/host-response.schema.d.ts";
import { createPiEnvironment } from "./session/pi-agent-directory.ts";

const TIMEOUT = { timeout: 10_000 };
const MAIN = join(import.meta.dirname, "main.ts");

const responseValidator = Compile(hostResponseSchema);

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
  "sends the checkout's git status, lists the folder it was started in, finds no pull request, and exits with code 0 after SIGTERM",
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
    sendCall(socket, 2, "readPullRequest", { directory: "." });
    assert.deepEqual(await receiveMessage(socket), { jsonrpc: "2.0", id: 2, result: null });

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
    await delay(10, undefined, { signal: t.signal });
  }

  host.kill("SIGHUP");
  assert.equal((await receiveFrame(socket)).opcode, CLOSE);
  socket.end();
  assert.deepEqual(await once(host, "exit"), [0, null]);

  await delay(1_200);
  assert(!existsSync(join(directory, "survived")));
});

await test("stages and commits a file in the folder it was started in", TIMEOUT, async (t) => {
  const directory = temporaryDirectory(t);
  git(directory, "init", "--quiet", "--initial-branch=main");
  write(directory, { file: "new" });
  const { socket } = await startHost(t, directory, "info", GIT_ENVIRONMENT);
  await confirmRegistration(socket);

  sendCall(socket, 1, "gitStage", { directory: ".", paths: ["file"] });
  assert.deepEqual(await receiveMessage(socket), { jsonrpc: "2.0", id: 1, result: null });
  sendCall(socket, 2, "gitCommit", { directory: ".", message: "change" });
  let answer = await receiveMessage(socket);
  while (!isHostResponse(answer)) {
    answer = await receiveMessage(socket);
  }
  assert.deepEqual(answer, { jsonrpc: "2.0", id: 2, result: null });

  assert.equal(git(directory, "show", "--format=%s", "--name-status"), "change\n\nA\tfile");
});

await test(
  "interrupts a hanging commit after SIGTERM, waits for its hook, and starts no action that waited",
  TIMEOUT,
  async (t) => {
    const directory = temporaryDirectory(t);
    git(directory, "init", "--quiet", "--initial-branch=main");
    write(directory, {
      ".git/info/exclude": "api-key",
      // Ends with the checkout, so that it can't outlive a test that failed.
      ".git/hooks/pre-commit": `#!/bin/sh
trap 'sleep 0.5; touch .git/cleaned-up; exit 1' INT
touch .git/started
while [ -d .git ]; do sleep 0.1; done
`,
      committed: "new",
      waiting: "new",
    });
    chmodSync(join(directory, ".git/hooks/pre-commit"), 0o755);
    git(directory, "add", "committed");
    const { host, socket } = await startHost(t, directory, "info", GIT_ENVIRONMENT);
    await confirmRegistration(socket);
    sendCall(socket, 1, "gitCommit", { directory: ".", message: "change" });
    while (!existsSync(join(directory, ".git/started"))) {
      await delay(10, undefined, { signal: t.signal });
    }
    sendCall(socket, 2, "gitStage", { directory: ".", paths: ["waiting"] });
    // The host answers these pings only after it has received the second call.
    await assertNothingSent(socket);

    host.kill("SIGTERM");
    assert.equal((await receiveFrame(socket)).opcode, CLOSE);
    socket.end();
    assert.deepEqual(await once(host, "exit"), [0, null]);

    assert(existsSync(join(directory, ".git/cleaned-up")), "The host didn't wait for the hook");
    assert.deepEqual(git(directory, "status", "--porcelain", "--branch").split("\n"), [
      "## No commits yet on main",
      "A  committed",
      "?? waiting",
    ]);
  },
);

await test(
  "opens a terminal in the folder it was started in, and waits for its shell to end after SIGTERM",
  TIMEOUT,
  async (t) => {
    const directory = temporaryDirectory(t);
    // Without a home of its own, the shell adds the command below to the user's history.
    const { host, socket } = await startHost(t, directory, "info", { HOME: directory });
    await confirmRegistration(socket);
    sendNotification(socket, "openTerminal", { id: "a", columns: 80, rows: 24 });
    // The program takes the shell's place, so that the signal for the shell reaches it.
    const program =
      "trap 'sleep 0.5; touch ended; exit' HUP; touch started; while :; do sleep 0.1; done";
    writeFileSync(join(directory, "program"), program);
    sendNotification(socket, "writeTerminal", { id: "a", data: "exec sh ./program\n" });
    while (!existsSync(join(directory, "started"))) {
      await delay(10, undefined, { signal: t.signal });
    }

    host.kill("SIGTERM");
    while ((await receiveFrame(socket)).opcode !== CLOSE) {}
    socket.end();
    assert.deepEqual(await once(host, "exit"), [0, null]);

    assert(existsSync(join(directory, "ended")), "The host didn't wait for the shell");
  },
);

await test("stops a running gh after SIGTERM instead of waiting for it", TIMEOUT, async (t) => {
  const directory = temporaryDirectory(t);
  write(directory, { gh: "#!/bin/sh\ntouch started; sleep 1; touch survived\n" });
  chmodSync(join(directory, "gh"), 0o755);
  const environment = { PATH: `${directory}:${process.env.PATH}` };
  const { host, socket } = await startHost(t, directory, "info", environment);
  await confirmRegistration(socket);
  sendCall(socket, 1, "readPullRequest", { directory: "." });
  while (!existsSync(join(directory, "started"))) {
    await delay(10, undefined, { signal: t.signal });
  }

  host.kill("SIGTERM");
  assert.equal((await receiveFrame(socket)).opcode, CLOSE);
  socket.end();
  assert.deepEqual(await once(host, "exit"), [0, null]);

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

await test("ends the host with exit code 1, and logs the invalid setting to stdout", () => {
  const { status, stdout } = spawnSync(process.execPath, [MAIN], { env: {}, encoding: "utf8" });

  assert.match(stdout, /MISSION_CONTROL_URL must be set/);
  assert.equal(status, 1);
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
  const host = spawn(process.execPath, [MAIN], {
    cwd: directory,
    env: {
      ...environment,
      MISSION_CONTROL_URL: app.url,
      MISSION_CONTROL_API_KEY_FILE: keyFile,
      DEV_HOST_LOG_LEVEL: logLevel,
      DEV_HOST_NAME: "build-box",
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  t.after(() => host.kill("SIGKILL"));
  const handshake = await nextHandshake(app.server);
  accept(handshake);
  await receiveMessage(handshake.socket);
  return { host, socket: handshake.socket };
}

function isHostResponse(message: unknown): message is HostResponse {
  return responseValidator.Check(message);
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
