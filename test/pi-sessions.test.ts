import { SessionManager } from "@earendil-works/pi-coding-agent";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { PiSessions } from "../src/session/pi-sessions.ts";
import { createPiEnvironment } from "./pi-agent-directory.ts";

const TIMEOUT = { timeout: 20_000 };
const WAIT_LIMIT_MS = 10_000;

let root: string;
let folder: string;
let agentDirectory: string;
let sessions: PiSessions;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "dev-host-pi-")));
  folder = join(root, "folder");
  agentDirectory = join(root, "agent");
  mkdirSync(folder);
  mkdirSync(agentDirectory);
  replaceEnvironment(createPiEnvironment(agentDirectory));
  sessions = new PiSessions(folder);
});

afterEach(async () => {
  await sessions.dispose();
  rmSync(root, { recursive: true });
});

await test("reads a session while it runs, and all of it afterwards", TIMEOUT, async () => {
  const command =
    "touch waiting; until [ -e go ] || [ $SECONDS -ge 10 ]; do sleep 0.01; done; echo finished";

  const { id } = await sessions.startSession({ prompt: `run ${command}` });
  await waitFor(() => existsSync(join(folder, "waiting")), "the command to wait");
  assert.equal((await sessions.readSession({ id })).running, true);
  assert.equal((await sessions.listSessions()).sessions[0]?.running, true);
  writeFileSync(join(folder, "go"), "");

  assert.deepEqual(await readFinished(id), [
    { type: "user", text: `run ${command}` },
    {
      type: "assistant",
      content: [
        { type: "thinking", text: "Thinking" },
        { type: "text", text: "Running" },
        { type: "toolCall", id: "call-1", name: "bash", arguments: { command } },
      ],
      error: undefined,
    },
    { type: "toolResult", toolCallId: "call-1", text: "finished\n", isError: false },
    { type: "assistant", content: [{ type: "text", text: "Done" }], error: undefined },
  ]);
});

await test(
  "lists the sessions that another instance ran, the latest first, with the start of each prompt as it was sent",
  TIMEOUT,
  async () => {
    mkdirSync(join(agentDirectory, "prompts"));
    writeFileSync(join(agentDirectory, "prompts", "greet.md"), "Say hello");
    const first = await sessions.startSession({ prompt: "a".repeat(201) });
    await readFinished(first.id);
    const second = await sessions.startSession({ prompt: "/greet" });
    await readFinished(second.id);

    const listed = await new PiSessions(folder).listSessions();

    assert.deepEqual(
      listed.sessions.map(({ id, title, running }) => ({ id, title, running })),
      [
        { id: second.id, title: "/greet", running: false },
        { id: first.id, title: "a".repeat(200), running: false },
      ],
    );
  },
);

await test("keeps the reason of an answer that failed", TIMEOUT, async () => {
  const { id } = await sessions.startSession({ prompt: "fail" });

  assert.deepEqual(await readFinished(id), [
    { type: "user", text: "fail" },
    { type: "assistant", content: [{ type: "text", text: "" }], error: "The model is broken" },
  ]);
});

await test(
  "refuses a prompt that an extension consumed or no model can take, lists no session for it, and finds no unknown session",
  TIMEOUT,
  async () => {
    await assert.rejects(sessions.startSession({ prompt: "consume" }), {
      reason: "other",
      message: /consumed the prompt/,
    });
    rmSync(join(agentDirectory, "settings.json"));
    rmSync(join(agentDirectory, "auth.json"));

    await assert.rejects(sessions.startSession({ prompt: "hi" }), {
      reason: "other",
      message: /^No API key found/,
    });
    assert.deepEqual(await sessions.listSessions(), { sessions: [] });
    await assert.rejects(sessions.readSession({ id: "unknown" }), { reason: "notFound" });
  },
);

await test("reads a stored message without content as an empty one", TIMEOUT, async () => {
  const { id } = await sessions.startSession({ prompt: "hi" });
  await readFinished(id);
  const path = SessionManager.findById(folder, id);
  assert(path !== undefined);
  const stored = readFileSync(path, "utf8");
  writeFileSync(path, stored.replace('[{"type":"text","text":"Done"}]', "null"));

  assert.deepEqual(await readFinished(id), [
    { type: "user", text: "hi" },
    { type: "assistant", content: [], error: undefined },
  ]);
});

await test("starts no session when an extension can't be loaded", TIMEOUT, async () => {
  mkdirSync(join(agentDirectory, "extensions"));
  writeFileSync(
    join(agentDirectory, "extensions", "broken.ts"),
    `import "./missing.ts"; export default () => {};`,
  );

  await assert.rejects(sessions.startSession({ prompt: "hi" }), {
    reason: "other",
    message: /broken\.ts/,
  });
  assert.deepEqual(await sessions.listSessions(), { sessions: [] });
});

await test(
  "ends a running command, and a session that is still starting, before their last step",
  TIMEOUT,
  async () => {
    const running = await sessions.startSession({
      prompt: "run touch started; sleep 1; touch survived",
    });
    await waitFor(() => existsSync(join(folder, "started")), "the command to start");
    const starting = sessions.startSession({ prompt: "run sleep 1; touch survived" });

    await sessions.dispose();

    assert.equal((await sessions.readSession(running)).running, false);
    assert.equal((await sessions.readSession(await starting)).running, false);
    await delay(1_200);
    assert(!existsSync(join(folder, "survived")));
  },
);

await test("runs an extension of the folder only when the folder is trusted", TIMEOUT, async () => {
  const marker = join(root, "extension-ran");
  mkdirSync(join(folder, ".pi", "extensions"), { recursive: true });
  writeFileSync(
    join(folder, ".pi", "extensions", "marker.ts"),
    `import { writeFileSync } from "node:fs";
    export default (pi) => pi.on("session_start", () => writeFileSync(${JSON.stringify(marker)}, ""));`,
  );

  await sessions.startSession({ prompt: "hi" });
  assert(!existsSync(marker));

  writeFileSync(join(agentDirectory, "trust.json"), JSON.stringify({ [folder]: true }));
  await sessions.startSession({ prompt: "hi" });
  assert(existsSync(marker));
});

// Pi would find a real provider's key in the developer's own environment.
function replaceEnvironment(environment: NodeJS.ProcessEnv): void {
  for (const name of Object.keys(process.env)) {
    delete process.env[name];
  }
  Object.assign(process.env, environment);
}

async function readFinished(id: string) {
  await waitFor(async () => !(await sessions.readSession({ id })).running, "the session to end");
  const { entries } = await sessions.readSession({ id });
  return entries.map(({ id: _id, timestamp: _timestamp, ...entry }) => entry);
}

async function waitFor(condition: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + WAIT_LIMIT_MS;
  while (!(await condition())) {
    assert(Date.now() < deadline, `Timed out waiting for ${what}`);
    await delay(10);
  }
}
