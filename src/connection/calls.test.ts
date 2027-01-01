import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { afterEach, beforeEach, test, type TestContext } from "node:test";
import { Compile } from "typebox/compile";
import hostResponseSchema from "../../protocol/host-response.schema.json" with { type: "json" };
import { fakeLogger } from "../common/fake-logger.ts";
import { startServices } from "../common/start-services.ts";
import { FileService } from "../files/file-service.ts";
import type { HostResponse, PullRequest } from "../protocol/host-response.schema.d.ts";
import { createConnectionContainer } from "./connection-test-container.ts";
import {
  accept,
  assertNothingSent,
  BINARY,
  nextHandshake,
  receiveMessage,
  REGISTERED,
  sendCall,
  sendFrame,
  startFakeApp,
  TEXT,
  type FakeApp,
} from "./fake-app.ts";
import { fakeFilesHandler } from "./fake-files-handler.ts";
import { fakeGitHandler } from "./fake-git-handler.ts";
import { fakeGitHubHandler } from "./fake-github-handler.ts";
import { fakeSessionsHandler } from "./fake-sessions-handler.ts";
import {
  FailedOperation,
  type IFilesHandler,
  type IGitHandler,
  type IGitHubHandler,
} from "./types.ts";

const TIMEOUT = { timeout: 10_000 };
const LARGEST_ID = 4_294_967_295;

const responseValidator = Compile(hostResponseSchema);

let app: FakeApp;

beforeEach(async () => {
  app = await startFakeApp();
});

afterEach(() => app.close());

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
    const params = { path: "missing" };
    const binary = { type: "call", jsonrpc: "2.0", id: 1, method: "readFile", params };
    sendFrame(socket, BINARY, JSON.stringify(binary));
    sendFrame(socket, TEXT, "null");
    sendCall(socket, 2, "renameFile", { path: "a" });
    assert.deepEqual(await receiveError(socket), { id: 2, code: -32601, data: undefined });
    sendCall(socket, 3, "writeFile", { path: "without-content" });
    assert.deepEqual(await receiveError(socket), { id: 3, code: -32601, data: undefined });
    sendCall(socket, 4, "gitUnstage", { directory: ".", paths: [] });
    assert.deepEqual(await receiveError(socket), { id: 4, code: -32601, data: undefined });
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

await test("carries out each git call with the function of its own name", TIMEOUT, async (t) => {
  const git = fakeGitHandler();
  const { socket } = await startRegistered(t, fakeFilesHandler(), git);
  const directory = "folder";
  const inDirectory = { directory };
  const withPaths = { directory, paths: ["file"] };
  const withId = { directory, id: "entry-1" };
  const changes = { root: "/checkout/", staged: [], unstaged: [], conflicted: [] };
  const calls = [
    ["gitListChanges", "listChanges", inDirectory, changes],
    ["gitListBranches", "listBranches", inDirectory, { local: [], remote: [] }],
    ["gitStage", "stage", withPaths, null],
    ["gitUnstage", "unstage", withPaths, null],
    ["gitReject", "reject", withPaths, null],
    ["gitCommit", "commit", { directory, message: "change" }, null],
    ["gitPull", "pull", inDirectory, null],
    ["gitPush", "push", inDirectory, null],
    ["gitSync", "sync", inDirectory, null],
    ["gitCheckout", "checkout", { directory, branch: "topic" }, { outcome: "switched" }],
    ["gitListStash", "listStash", inDirectory, { entries: [] }],
    ["gitDropStash", "dropStash", withId, null],
    ["gitRestoreStash", "restoreStash", withId, null],
  ] as const;

  for (const [id, [method, name, params, result]] of calls.entries()) {
    const { mock } = t.mock.method(git, name);

    sendCall(socket, id, method, params);

    assert.deepEqual(await receiveMessage(socket), { jsonrpc: "2.0", id, result }, method);
    assert.deepEqual(
      mock.calls.map((call) => call.arguments),
      [[params]],
      method,
    );
  }
});

await test("answers with a pull request, and with null without one", TIMEOUT, async (t) => {
  const github = fakeGitHubHandler();
  const { mock } = t.mock.method(github, "readPullRequest");
  const { socket } = await startRegistered(t, fakeFilesHandler(), fakeGitHandler(), github);
  const pullRequest: PullRequest = {
    number: 7,
    url: "https://github.com/owner/repository/pull/7",
    state: "open",
    additions: 120,
    deletions: 30,
    changedFiles: 4,
    review: null,
  };
  mock.mockImplementationOnce(async () => pullRequest);

  sendCall(socket, 1, "readPullRequest", { directory: "folder" });
  assert.deepEqual(await receiveMessage(socket), { jsonrpc: "2.0", id: 1, result: pullRequest });
  assert.deepEqual(mock.calls[0]?.arguments, [{ directory: "folder" }]);

  sendCall(socket, 2, "readPullRequest", { directory: "folder" });
  assert.deepEqual(await receiveMessage(socket), { jsonrpc: "2.0", id: 2, result: null });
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
    const host = spawn(process.execPath, [script, app.url], { stdio: "ignore" });
    t.after(() => host.kill("SIGKILL"));
    const socket = await nextRegistration();

    sendCall(socket, 1, "deleteFile", { path: "a" });

    assert.deepEqual(await once(host, "exit", { signal: AbortSignal.timeout(5_000) }), [1, null]);
  },
);

function temporaryDirectory(t: TestContext): string {
  const directory = mkdtempSync(join(tmpdir(), "dev-host-"));
  t.after(() => rmSync(directory, { recursive: true }));
  return directory;
}

async function startRegistered(
  t: TestContext,
  files: IFilesHandler,
  git: IGitHandler = fakeGitHandler(),
  github: IGitHubHandler = fakeGitHubHandler(),
) {
  const container = createConnectionContainer(
    app.url,
    fakeLogger(),
    5_000,
    files,
    fakeSessionsHandler(),
    git,
    github,
  );
  const services = startServices(container);
  t.after(() => services.dispose(), TIMEOUT);
  return { socket: await nextRegistration() };
}

async function nextRegistration(): Promise<Duplex> {
  const handshake = await nextHandshake(app.server);
  accept(handshake);
  await receiveMessage(handshake.socket);
  sendFrame(handshake.socket, TEXT, REGISTERED);
  return handshake.socket;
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
