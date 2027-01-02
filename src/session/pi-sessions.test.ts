import { SessionManager } from "@earendil-works/pi-coding-agent";
import { Container } from "inversify";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fakeConfig, type ConfigOverrides } from "../config/fake-config.ts";
import { IConfig } from "../config/config.ts";
import { PiSettings } from "../pi-settings/pi-settings.ts";
import { IPiSettings } from "../pi-settings/types.ts";
import { createPiEnvironment } from "./pi-agent-directory.ts";
import { PiSessions } from "./pi-sessions.ts";
import { sessionModules } from "./service-registry.ts";
import { SessionFactory } from "./session-factory.ts";

const TIMEOUT = { timeout: 20_000 };
const WAIT_LIMIT_MS = 10_000;
const WAIT_FOR_GO =
  "touch waiting; until [ -e go ] || [ $SECONDS -ge 10 ]; do sleep 0.01; done; echo finished";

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
  sessions = createSessions();
});

afterEach(async () => {
  await sessions.dispose();
  rmSync(root, { recursive: true });
});

await test("reads a session while it runs, and all of it afterwards", TIMEOUT, async () => {
  const { id } = await sessions.startSession({ prompt: `run ${WAIT_FOR_GO}` });
  await waitFor(() => existsSync(join(folder, "waiting")), "the command to wait");
  assert.equal((await sessions.readSession({ id })).running, true);
  assert.equal((await sessions.listSessions()).sessions[0]?.running, true);
  writeFileSync(join(folder, "go"), "");

  assert.deepEqual(await readFinished(id), [
    { type: "user", text: `run ${WAIT_FOR_GO}` },
    {
      type: "assistant",
      content: [
        { type: "thinking", text: "Thinking" },
        { type: "text", text: "Running" },
        { type: "toolCall", id: "call-1", name: "bash", arguments: { command: WAIT_FOR_GO } },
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

    const listed = await createSessions().listSessions();

    assert.deepEqual(
      listed.sessions.map(({ id, title, running }) => ({ id, title, running })),
      [
        { id: second.id, title: "/greet", running: false },
        { id: first.id, title: "a".repeat(200), running: false },
      ],
    );
  },
);

await test(
  "queues the prompts that are sent during a run, except one that an extension consumed, and answers them after it",
  TIMEOUT,
  async () => {
    const { id } = await sessions.startSession({ prompt: `run ${WAIT_FOR_GO}` });
    await waitFor(() => existsSync(join(folder, "waiting")), "the command to wait");

    await sessions.sendPrompt({ id, prompt: "second" });
    await assert.rejects(sessions.sendPrompt({ id, prompt: "consume" }), { reason: "other" });
    await sessions.sendPrompt({ id, prompt: "third" });

    assert.deepEqual((await sessions.readSession({ id })).queued, ["second", "third"]);
    writeFileSync(join(folder, "go"), "");
    assert.deepEqual(await readConversation(id), [
      `run ${WAIT_FOR_GO}`,
      "assistant",
      "toolResult",
      "assistant",
      "second",
      "assistant",
      "third",
      "assistant",
    ]);
  },
);

await test(
  "continues a session that another instance ran, once for two prompts at the same time, and answers both",
  TIMEOUT,
  async () => {
    const { id } = await sessions.startSession({ prompt: "first" });
    await readFinished(id);
    sessions = createSessions();
    const hold = holdSessionsAt("session_start");

    const sent = Promise.all([
      sessions.sendPrompt({ id, prompt: "second" }),
      sessions.sendPrompt({ id, prompt: "third" }),
    ]);

    await waitFor(() => hold.reached() === 1, "the session to start");
    assert.deepEqual(await listWithoutTimes(), [{ id, title: "first", running: false }]);
    hold.release();
    await sent;
    assert.deepEqual(await readConversation(id), [
      "first",
      "assistant",
      "second",
      "assistant",
      "third",
      "assistant",
    ]);
    assert.equal(hold.reached(), 1);
  },
);

await test(
  "continues a session only when it has ended, and once, for two prompts that are sent while its run is ending",
  TIMEOUT,
  async () => {
    const hold = holdSessionsAt("agent_settled");
    const { id } = await sessions.startSession({ prompt: "first" });
    await waitFor(() => hold.reached() === 1, "the run to end");

    const sent = Promise.all([
      sessions.sendPrompt({ id, prompt: `run ${WAIT_FOR_GO}` }),
      sessions.sendPrompt({ id, prompt: "third" }),
    ]);
    hold.release();
    await sent;

    assert.equal((await sessions.readSession({ id })).running, true);
    writeFileSync(join(folder, "go"), "");
    assert.deepEqual(await readConversation(id), [
      "first",
      "assistant",
      `run ${WAIT_FOR_GO}`,
      "assistant",
      "toolResult",
      "assistant",
      "third",
      "assistant",
    ]);
  },
);

await test(
  "gives up on a prompt that waits too long for its session, and doesn't send it later",
  TIMEOUT,
  async () => {
    const { id } = await sessions.startSession({ prompt: "first" });
    await readFinished(id);
    sessions = createSessions({ host: { promptWaitLimitMs: 100 } });
    const hold = holdSessionsAt("session_start");
    const continued = sessions.sendPrompt({ id, prompt: "second" });

    await assert.rejects(sessions.sendPrompt({ id, prompt: "third" }), { reason: "timedOut" });

    assert.deepEqual(await readConversation(id), ["first", "assistant"]);
    hold.release();
    await continued;
    assert.deepEqual(await readConversation(id), ["first", "assistant", "second", "assistant"]);
  },
);

await test(
  "answers the first prompt after a run that an extension started before it",
  TIMEOUT,
  async () => {
    mkdirSync(join(agentDirectory, "extensions"));
    writeFileSync(
      join(agentDirectory, "extensions", "starter.ts"),
      `export default (pi) => pi.on("session_start", () => pi.sendUserMessage("extension"));`,
    );

    const { id } = await sessions.startSession({ prompt: "first" });

    assert.deepEqual(await readConversation(id), ["extension", "assistant", "first", "assistant"]);
  },
);

await test(
  "refuses a prompt for a session whose file it can read but not write",
  { ...TIMEOUT, skip: process.getuid?.() === 0 && "The superuser can write every file" },
  async () => {
    const { id } = await sessions.startSession({ prompt: "first" });
    await readFinished(id);
    const path = SessionManager.findById(folder, id);
    assert(path !== undefined);
    chmodSync(path, 0o444);

    await assert.rejects(sessions.sendPrompt({ id, prompt: "second" }), {
      reason: "other",
      message: /^EACCES/,
    });

    assert.deepEqual(await readConversation(id), ["first", "assistant"]);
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
    await assert.rejects(sessions.sendPrompt({ id: "unknown", prompt: "hi" }), {
      reason: "notFound",
    });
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

await test(
  "stores its sessions in the configured folder, and finds them there",
  TIMEOUT,
  async () => {
    const sessionDirectory = join(root, "sessions");
    sessions = createSessions({ pi: { sessionDirectory } });

    const { id } = await sessions.startSession({ prompt: "hi" });

    assert.equal((await readFinished(id)).length, 2);
    assert.equal(readdirSync(sessionDirectory).length, 1);
    assert.deepEqual(await listWithoutTimes(), [{ id, title: "hi", running: false }]);
  },
);

await test(
  "runs each prompt with the profile that is set by then, also in a session that it continues",
  TIMEOUT,
  async () => {
    const settings = new PiSettings(agentDirectory);
    sessions = createSessions({}, settings);
    settings.setProfile({ shellCommandPrefix: "echo first;" });
    const { id } = await sessions.startSession({ prompt: "run echo command" });
    await readFinished(id);

    settings.setProfile({ shellCommandPrefix: "echo second;" });
    await sessions.sendPrompt({ id, prompt: "run echo command" });

    const results = (await readFinished(id)).filter((entry) => entry.type === "toolResult");
    assert.deepEqual(
      results.map(({ text }) => text),
      ["first\ncommand\n", "second\ncommand\n"],
    );
  },
);

await test("starts no session when Pi can't read its settings", TIMEOUT, async () => {
  writeFileSync(join(agentDirectory, "settings.json"), "{");

  await assert.rejects(sessions.startSession({ prompt: "hi" }), {
    reason: "other",
    message: /settings\.json/,
  });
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

await test("starts no session when Pi refuses an extension's provider", TIMEOUT, async () => {
  mkdirSync(join(agentDirectory, "extensions"));
  writeFileSync(
    join(agentDirectory, "extensions", "provider.ts"),
    `export default (pi) => pi.registerProvider("other", { models: [{ id: "other-1" }] });`,
  );

  await assert.rejects(sessions.startSession({ prompt: "hi" }), {
    reason: "other",
    message: /provider\.ts/,
  });
});

await test(
  "ends a running session when the host stops, without waiting for an earlier one that is still starting, and then ends that one too",
  TIMEOUT,
  async () => {
    const hold = holdSessionsAt("session_start");
    const starting = sessions.startSession({ prompt: "run sleep 30" });
    await waitFor(() => hold.reached() === 1, "the first session to start");
    rmSync(join(agentDirectory, "extensions"), { recursive: true });
    const running = await sessions.startSession({ prompt: "run touch started; sleep 30" });
    await waitFor(() => existsSync(join(folder, "started")), "the command to start");

    const stopped = sessions.dispose();

    await readFinished(running.id);
    hold.release();
    await stopped;
    assert.equal((await sessions.readSession(await starting)).running, false);
  },
);

await test(
  "starts sessions at the same time, and lists only the one whose prompt Pi accepts, once it has",
  TIMEOUT,
  async () => {
    const hold = holdSessionsAt("session_start");
    const prompt = "run touch started; sleep 30";
    const accepted = sessions.startSession({ prompt });
    const refused = sessions.startSession({ prompt: "consume" });
    await waitFor(() => hold.reached() === 2, "both sessions to start");
    assert.deepEqual(await sessions.listSessions(), { sessions: [] });

    hold.release();

    await assert.rejects(refused, { reason: "other" });
    const { id } = await accepted;
    await waitFor(() => existsSync(join(folder, "started")), "the command to start");
    assert.deepEqual(await listWithoutTimes(), [{ id, title: prompt, running: true }]);
  },
);

await test(
  "lists a session first, and reads it, from the moment Pi has accepted its prompt, which is before Pi stores it",
  TIMEOUT,
  async () => {
    const earlier = await sessions.startSession({ prompt: "hi" });
    await readFinished(earlier.id);
    const hold = holdSessionsAt("agent_start");
    const prompt = "b".repeat(201);

    const { id } = await sessions.startSession({ prompt });

    assert.deepEqual(await sessions.readSession({ id }), {
      running: true,
      entries: [],
      queued: [],
    });
    assert.deepEqual(await listWithoutTimes(), [
      { id, title: "b".repeat(200), running: true },
      { id: earlier.id, title: "hi", running: false },
    ]);
    hold.release();
  },
);

await test(
  "drops the prompt that waits when the host stops, and refuses one that is sent meanwhile",
  TIMEOUT,
  async () => {
    const { id } = await sessions.startSession({ prompt: `run ${WAIT_FOR_GO}` });
    await waitFor(() => existsSync(join(folder, "waiting")), "the command to wait");
    await sessions.sendPrompt({ id, prompt: "waiting" });

    const stopped = sessions.dispose();

    await assert.rejects(sessions.sendPrompt({ id, prompt: "late" }), {
      reason: "hostStopping",
    });
    await stopped;
    assert.deepEqual(await readConversation(id), [
      `run ${WAIT_FOR_GO}`,
      "assistant",
      "toolResult",
      "assistant",
    ]);
  },
);

await test("refuses a session that is asked for while the host stops", TIMEOUT, async () => {
  const stopped = sessions.dispose();

  await assert.rejects(sessions.startSession({ prompt: "hi" }), {
    reason: "hostStopping",
  });
  await stopped;
  assert.deepEqual(await sessions.listSessions(), { sessions: [] });
});

await test(
  "reports that Pi refused a session only when the session has ended, which its extensions are told of",
  TIMEOUT,
  async (t) => {
    const hold = holdSessionsAt("session_shutdown");
    const reported = t.mock.fn();
    const refused = sessions.startSession({ prompt: "consume" }).finally(reported);
    await waitFor(() => hold.reached() === 1, "the session to end");
    assert.equal(reported.mock.callCount(), 0);

    hold.release();

    await assert.rejects(refused, { reason: "other" });
    assert.equal(hold.reached(), 1);
  },
);

await test(
  "lists a session as running until its extensions have handled the shutdown, which they are told of once though the host stops meanwhile",
  TIMEOUT,
  async () => {
    const hold = holdSessionsAt("session_shutdown");
    const { id } = await sessions.startSession({ prompt: "hi" });
    await waitFor(() => hold.reached() === 1, "the run to end");
    assert.deepEqual(await listWithoutTimes(), [{ id, title: "hi", running: true }]);

    const stopped = sessions.dispose();
    hold.release();
    await stopped;

    assert.equal(hold.reached(), 1);
    assert.equal((await sessions.readSession({ id })).running, false);
  },
);

await test(
  "ends the host with exit code 1 when a session fails after Pi has accepted its prompt",
  TIMEOUT,
  () => {
    // Pi can't create its sessions folder where a file is.
    writeFileSync(join(agentDirectory, "sessions"), "");

    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [join(import.meta.dirname, "start-failing-session.ts")],
      { cwd: folder, encoding: "utf8", timeout: 10_000 },
    );

    assert.equal(stdout, "Pi has accepted the prompt\n");
    assert.match(stderr, /ENOTDIR/);
    assert.equal(status, 1);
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

function createSessions(
  overrides?: ConfigOverrides,
  settings = new PiSettings(agentDirectory),
): PiSessions {
  const config = fakeConfig(overrides);
  const host = new Container({ defaultScope: "Singleton" });
  host.bind<IConfig>(IConfig).toConstantValue(config);
  host.bind<IPiSettings>(IPiSettings).toConstantValue(settings);
  return new PiSessions(folder, new SessionFactory(host, sessionModules), config);
}

/**
 * The handler gives up after 15 seconds, later than `waitFor` does, so a test that waits for something else fails
 * instead of passing late.
 */
function holdSessionsAt(event: string) {
  const reached = join(root, `${event}-reached`);
  const released = join(root, `${event}-released`);
  mkdirSync(join(agentDirectory, "extensions"));
  writeFileSync(
    join(agentDirectory, "extensions", "hold.ts"),
    `import { appendFileSync, existsSync } from "node:fs";
    import { setTimeout as delay } from "node:timers/promises";
    export default (pi) => pi.on(${JSON.stringify(event)}, async () => {
      appendFileSync(${JSON.stringify(reached)}, "x");
      for (let waited = 0; waited < 15_000 && !existsSync(${JSON.stringify(released)}); waited += 10) {
        await delay(10);
      }
    });`,
  );
  return {
    reached: () => (existsSync(reached) ? readFileSync(reached, "utf8").length : 0),
    release: () => writeFileSync(released, ""),
  };
}

async function listWithoutTimes() {
  const { sessions: listed } = await sessions.listSessions();
  return listed.map(({ modifiedAt: _modifiedAt, ...session }) => session);
}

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

async function readConversation(id: string): Promise<string[]> {
  const entries = await readFinished(id);
  return entries.map((entry) => (entry.type === "user" ? entry.text : entry.type));
}

async function waitFor(condition: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + WAIT_LIMIT_MS;
  while (!(await condition())) {
    assert(Date.now() < deadline, `Timed out waiting for ${what}`);
    await delay(10);
  }
}
