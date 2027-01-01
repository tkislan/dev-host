import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, mock, test, type Mock, type TestContext } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { fakeLogger } from "../common/fake-logger.ts";
import type { IAppConnection } from "../connection/types.ts";
import type { HostNotification } from "../protocol/host-notification.schema.d.ts";
import type { TerminalSize } from "../protocol/server-message.schema.d.ts";
import { Terminals } from "./terminals.ts";

const TIMEOUT = { timeout: 10_000 };
const WAIT = { interval: 10, timeout: 5_000 };
const SIZE = { id: "a", columns: 80, rows: 24 };
const ENDED: HostNotification = { jsonrpc: "2.0", method: "terminalEnded", params: { id: "a" } };

let directory: string;
let events: IAppConnection["events"];
let send: Mock<IAppConnection["send"]>;
let unsentBytes: Mock<() => number>;
let terminals: Terminals;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "dev-host-terminal-"));
  // The shell would read the user's own profile, and add the test's commands to their history.
  process.env["HOME"] = directory;
  events = new EventEmitter();
  send = mock.fn<IAppConnection["send"]>();
  unsentBytes = mock.fn(() => 0);
  const app: IAppConnection = {
    events,
    send,
    get unsentBytes() {
      return unsentBytes();
    },
  };
  terminals = new Terminals(directory, app, fakeLogger());
  terminals.activate();
  notify("openTerminal", SIZE);
});

afterEach(async () => {
  await terminals.dispose();
  rmSync(directory, { recursive: true });
});

await test(
  "lists a terminal after a reconnect, and sends its screen and further output when the app attaches again",
  TIMEOUT,
  async (t) => {
    type("expr 1111111 + 2222222\n");
    await waitForOutput(t, /3333333/);

    send.mock.resetCalls();
    events.emit("registered");
    type("expr 2222222 + 2222222\n");
    await waitForChecks(t, 1);
    assert.deepEqual(sent(), [list("a")]);

    notify("attachTerminal", { ...SIZE, columns: 100, rows: 30 });
    await waitForOutput(t, /3333333[^]*4444444/);
    assert(output().startsWith("\x1bc"), "The app would draw over the old screen");
    assert(output().includes("\x1b[?1006h"), "The mouse would stop working");

    type("stty size\n");
    await waitForOutput(t, /30 100/);
  },
);

await test("shows the same shell when the app opens a terminal again", TIMEOUT, async (t) => {
  type("expr 1111111 + 2222222\n");
  await waitForOutput(t, /3333333/);

  send.mock.resetCalls();
  notify("openTerminal", SIZE);
  await waitForOutput(t, /3333333/);
});

await test("shows the cursor as a full-screen program left it", TIMEOUT, async (t) => {
  type(`sh -c 'printf "\\033[24;1H%080d\\033[5;7H\\033[?25l" 0; read -r answer'\n`);
  await waitForOutput(t, /0{80}[^]*\[\?25l/);

  send.mock.resetCalls();
  notify("attachTerminal", SIZE);
  await waitForOutput(t, /0{80}/);
  assert(output().includes("\x1b[5;7H"), "Typed text would appear in the wrong column");
  assert(output().includes("\x1b[?25l"), "A hidden cursor would appear");
});

await test(
  "completes an escape sequence that the app attaches in the middle of",
  TIMEOUT,
  async (t) => {
    const wait = (file: string) => `until [ -e ${file} ]; do sleep 0.01; done`;
    const program = `printf "begun\\033"; ${wait("more")}; printf "[3"; ${wait("go")}; printf 1mred`;
    type(`sh -c '${program}'\n`);
    await waitForOutput(t, /begun.$/);
    writeFileSync(join(directory, "more"), "");
    await waitForOutput(t, /begun.\[3$/);

    send.mock.resetCalls();
    notify("attachTerminal", SIZE);
    await waitForOutput(t, /begun/);
    writeFileSync(join(directory, "go"), "");
    await waitForOutput(t, /\[31mred/);
  },
);

await test(
  "sends a shell's last output before the terminal's end and a list without it, and opens no shell for a later attach",
  TIMEOUT,
  async (t) => {
    type(`exec sh -c 'echo "pid $$"; until [ -e go ]; do sleep 0.01; done; echo last'\n`);
    const [, pid] = await waitForOutput(t, /pid (\d+)/);

    // Blocks the event loop, so that the host learns of the last output and the shell's end together.
    const end = `touch go; while kill -0 ${pid} 2>/dev/null; do sleep 0.01; done`;
    execFileSync("sh", ["-c", end], { cwd: directory, timeout: 5_000 });
    await t.waitFor(() => assert(sent().some(({ method }) => method === "terminalEnded")), WAIT);

    assert.match(output(), /last\r\n$/);
    assert.deepEqual(sent().slice(-2), [ENDED, list()]);

    send.mock.resetCalls();
    notify("attachTerminal", SIZE);
    assert.deepEqual(sent(), [ENDED]);
  },
);

await test(
  "sends a shell's last output when the shell ends while more than 256 KiB is unsent",
  TIMEOUT,
  async (t) => {
    unsentBytes.mock.mockImplementation(() => 262_145);
    await waitForChecks(t, 1);
    type("exec expr 1111111 + 2222222\n");
    await t.waitFor(() => assert(sent().some(({ method }) => method === "terminalEnded")), WAIT);

    assert.match(output(), /3333333\r\n$/);
  },
);

await test("survives a resize at any moment while a shell ends", TIMEOUT, async (t) => {
  type("exit\n");

  while (!sent().some(({ method }) => method === "terminalEnded")) {
    notify("resizeTerminal", SIZE);
    await nextTurn(undefined, { signal: t.signal });
  }
});

await test("holds a flood back while more than 256 KiB is unsent", TIMEOUT, async (t) => {
  type("yes\n");
  await waitForOutput(t, /y\r\ny\r\n/);

  unsentBytes.mock.mockImplementation(() => 262_145);
  await waitForChecks(t, 1);
  send.mock.resetCalls();
  await waitForChecks(t, 5);
  assert.equal(send.mock.callCount(), 0);

  unsentBytes.mock.mockImplementation(() => 262_144);
  await waitForOutput(t, /y\r\ny\r\n/);
});

await test(
  "tells a program the window's new size, where the cursor is, and that the background is black",
  TIMEOUT,
  async (t) => {
    notify("resizeTerminal", { ...SIZE, columns: 100, rows: 30 });
    type(`sh -c 'stty size; printf "\\033[999;999H\\033[6n\\033]11;?\\007"; read -r answer'\n`);

    await waitForOutput(t, /30 100\r\n[^]*\[30;100R[^]*\]11;rgb:0000\/0000\/0000/);
  },
);

await test(
  "survives an erase above the cursor in the last cell of a screen without a scrollback",
  TIMEOUT,
  async (t) => {
    type("printf '\\033[3J\\033[999;999H\\033[1J\\033[?1J'\n");
    type("expr 1111111 + 2222222\n");
    await waitForOutput(t, /3333333/);
  },
);

await test(
  "survives a full-screen program that starts in a smaller window than before, which then grows",
  TIMEOUT,
  async (t) => {
    notify("resizeTerminal", { ...SIZE, rows: 10 });
    type("printf '\\033[?1049h'; seq 30; printf '\\033[H'; expr 1111111 + 2222222\n");
    await waitForOutput(t, /3333333/);

    notify("resizeTerminal", SIZE);
    type("printf '\\033[20;24r\\033[24;1H\\n'; expr 2222222 + 2222222\n");
    await waitForOutput(t, /4444444/);
  },
);

await test(
  "isn't held up by huge counts or a long list of colors, but takes a count as wide as the window",
  TIMEOUT,
  async (t) => {
    // Without a limit, each of them takes longer than the test waits.
    type("printf 'x\\033[200000000b\\033[2147483647I\\033[200000000Z'\n");
    type("printf '\\033[10000000L\\033[10000000M\\033[10000000S\\033[10000000T'\n");
    type("printf '\\033]4'; printf ';1;a%.0s' $(seq 200000); printf '\\007'\n");
    type("printf '\\033[2J\\033[Hx\\033[79b\\r\\n'; expr 1111111 + 2222222\n");
    await waitForOutput(t, /3333333/);

    send.mock.resetCalls();
    notify("attachTerminal", SIZE);
    await waitForOutput(t, /x{80}/);
  },
);

await test("kills a shell that ignores the signal to end", TIMEOUT, async (t) => {
  type(`exec sh -c 'trap "" HUP; echo "pid $$"; exec sleep 20'\n`);
  const [, pid] = await waitForOutput(t, /pid (\d+)/);

  await terminals.dispose();

  assert.throws(() => process.kill(Number(pid), 0), { code: "ESRCH" });
});

function type(data: string): void {
  events.emit("notification", {
    type: "notification",
    jsonrpc: "2.0",
    method: "writeTerminal",
    params: { id: "a", data },
  });
}

function notify(
  method: "openTerminal" | "attachTerminal" | "resizeTerminal",
  params: TerminalSize,
): void {
  events.emit("notification", { type: "notification", jsonrpc: "2.0", method, params });
}

function list(...ids: string[]): HostNotification {
  return { jsonrpc: "2.0", method: "terminals", params: { ids } };
}

function sent(): HostNotification[] {
  return send.mock.calls.map((call) => call.arguments[0]);
}

function output(): string {
  return sent()
    .map((message) => (message.method === "terminalOutput" ? message.params.data : ""))
    .join("");
}

function waitForOutput(t: TestContext, pattern: RegExp): Promise<RegExpExecArray> {
  return t.waitFor(() => {
    const match = pattern.exec(output());
    assert(match !== null, `No ${pattern} in ${JSON.stringify(output().slice(-500))}`);
    return match;
  }, WAIT);
}

function waitForChecks(t: TestContext, count: number): Promise<void> {
  unsentBytes.mock.resetCalls();
  return t.waitFor(() => assert(unsentBytes.mock.callCount() >= count), WAIT);
}
