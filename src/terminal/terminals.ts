import { SerializeAddon } from "@xterm/addon-serialize";
import headless from "@xterm/headless";
import { spawn, type IPty } from "node-pty";
import { userInfo } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import type { IHostService, ILogger } from "../common/types.ts";
import type { IAppConnection } from "../connection/types.ts";
import type { ServerNotification, TerminalSize } from "../protocol/server-message.schema.d.ts";

const SCROLLBACK_LINES = 1_000;
// Typed keys and the sessions' messages wait behind what is unsent.
const MAX_UNSENT_BYTES = 256 * 1024;
const UNSENT_CHECK_MS = 20;
const END_LIMIT_MS = 2_000;
// xterm.js lets the sessions have their turn only between two writes.
const PIECES = /[^]{1,512}/g;
const CLEAR = "\x1bc";
// The serializer leaves out the format of mouse reports. Programs that read the mouse ask for this one.
const SGR_MOUSE_REPORTS = "\x1b[?1006h";
// What can follow ESC in an escape sequence that isn't complete.
const SEQUENCE_START = /^(?:\[[0-?]*[ -/]*|[\]PX^_]\P{Cc}*|[ -/]*)$/u;
// A picture or a broken file can hold megabytes before its end.
const MAX_SEQUENCE_LENGTH = 64 * 1024;

interface Terminal {
  shell: IPty;
  screen: headless.Terminal;
  serializer: SerializeAddon;
  /** The sequence that shows or hides the cursor, as the program last asked for. */
  cursor: string;
  /** The start of an escape sequence at the end of the last output, or "". */
  unfinished: string;
  attached: boolean;
  resuming: NodeJS.Timeout | undefined;
  ended: PromiseWithResolvers<void>;
}

/**
 * Runs login shells that stay open until they or the host end, and shows them to the app. `dispose()` lets the shells
 * end by themselves, kills those that are left after 2 seconds, and waits for these as long again.
 */
export class Terminals implements IHostService {
  private readonly directory: string;
  private readonly app: IAppConnection;
  private readonly logger: ILogger;
  private readonly terminals = new Map<string, Terminal>();

  constructor(directory: string, app: IAppConnection, logger: ILogger) {
    this.directory = directory;
    this.app = app;
    this.logger = logger;
  }

  activate(): void {
    this.app.events.on("registered", this.register);
    this.app.events.on("notification", this.receive);
  }

  async dispose(): Promise<void> {
    this.app.events.off("registered", this.register);
    this.app.events.off("notification", this.receive);
    const ended = Promise.all(
      [...this.terminals.values()].map((terminal) => terminal.ended.promise),
    );
    for (const signal of ["SIGHUP", "SIGKILL"]) {
      for (const { shell } of this.terminals.values()) {
        shell.kill(signal);
      }
      await Promise.race([ended, delay(END_LIMIT_MS, undefined, { ref: false })]);
    }
  }

  private readonly register = (): void => {
    for (const terminal of this.terminals.values()) {
      terminal.attached = false;
    }
    if (this.terminals.size > 0) {
      this.sendList();
    }
  };

  private readonly receive = (message: ServerNotification): void => {
    switch (message.method) {
      case "openTerminal":
        this.attach(
          message.params,
          this.terminals.get(message.params.id) ?? this.open(message.params),
        );
        break;
      case "attachTerminal":
        this.attach(message.params, this.terminals.get(message.params.id));
        break;
      case "resizeTerminal":
        this.resize(message.params);
        break;
      case "writeTerminal":
        this.terminals.get(message.params.id)?.shell.write(message.params.data);
        break;
      case "registered":
        break;
      default:
        message satisfies never;
    }
  };

  private attach(params: TerminalSize, terminal: Terminal | undefined): void {
    const { id } = params;
    if (terminal === undefined) {
      this.app.send({ jsonrpc: "2.0", method: "terminalEnded", params: { id } });
      return;
    }
    this.resize(params);
    // Its callback runs between two pieces of output, so the app gets each piece in the redraw or after it.
    terminal.screen.write("", () => {
      terminal.attached = true;
      this.sendOutput(id, redraw(terminal));
    });
  }

  /** Returns `undefined` when the system refuses another process. */
  private open({ id, columns, rows }: TerminalSize): Terminal | undefined {
    let shell: IPty;
    try {
      shell = spawn(loginShell(), ["-l"], {
        cols: columns,
        cwd: this.directory,
        name: "xterm-256color",
        rows,
      });
    } catch (error) {
      this.logger.error("A terminal's shell can't be started", { error });
      return undefined;
    }
    const { screen, serializer } = createScreen(columns, rows, (answer) => shell.write(answer));
    const terminal: Terminal = {
      shell,
      screen,
      serializer,
      cursor: "\x1b[?25h",
      unfinished: "",
      attached: false,
      resuming: undefined,
      ended: Promise.withResolvers(),
    };
    // The serializer leaves out a hidden cursor, and the browser's xterm.js keeps one hidden through the reset.
    for (const final of ["h", "l"]) {
      screen.parser.registerCsiHandler({ prefix: "?", final }, (settings) => {
        if (settings.includes(25)) {
          terminal.cursor = `\x1b[?25${final}`;
        }
        return false;
      });
    }
    this.terminals.set(id, terminal);
    shell.onData((data) => {
      shell.pause();
      for (const piece of data.match(PIECES) ?? []) {
        screen.write(piece);
      }
      screen.write("", () => {
        terminal.unfinished = unfinishedSequence(terminal.unfinished + data);
        if (terminal.attached) {
          this.sendOutput(id, data);
        }
        this.resumeWhenSent(terminal);
      });
    });
    shell.onExit(() => {
      // Its callback runs after those of the shell's last output.
      screen.write("", () => {
        clearTimeout(terminal.resuming);
        this.terminals.delete(id);
        this.app.send({ jsonrpc: "2.0", method: "terminalEnded", params: { id } });
        this.sendList();
        terminal.ended.resolve();
      });
    });
    this.sendList();
    return terminal;
  }

  private resumeWhenSent(terminal: Terminal): void {
    // node-pty drops what isn't read 200 ms after the shell's end.
    if (this.app.unsentBytes > MAX_UNSENT_BYTES && isRunning(terminal.shell.pid)) {
      terminal.resuming = setTimeout(() => this.resumeWhenSent(terminal), UNSENT_CHECK_MS);
    } else {
      terminal.shell.resume();
    }
  }

  private resize({ id, columns, rows }: TerminalSize): void {
    const terminal = this.terminals.get(id);
    if (terminal === undefined) {
      return;
    }
    try {
      terminal.shell.resize(columns, rows);
    } catch {
      // The shell is ending: node-pty closes its terminal shortly before `onExit`.
      return;
    }
    terminal.screen.resize(columns, rows);
  }

  private sendList(): void {
    const ids = [...this.terminals.keys()];
    this.app.send({ jsonrpc: "2.0", method: "terminals", params: { ids } });
  }

  private sendOutput(id: string, data: string): void {
    this.app.send({ jsonrpc: "2.0", method: "terminalOutput", params: { id, data } });
  }
}

/** What shows the terminal in a browser as it is now, whatever the browser showed before. */
function redraw({ screen, serializer, cursor, unfinished }: Terminal): string {
  const { cursorX, cursorY } = screen.buffer.active;
  // The serializer puts the cursor a column too far left when the last row is full, as in tmux.
  const position = cursorX < screen.cols ? `\x1b[${cursorY + 1};${cursorX + 1}H` : "";
  return CLEAR + serializer.serialize() + position + SGR_MOUSE_REPORTS + cursor + unfinished;
}

function unfinishedSequence(output: string): string {
  const recent = output.slice(-MAX_SEQUENCE_LENGTH);
  const start = recent.lastIndexOf("\x1b");
  return start >= 0 && SEQUENCE_START.test(recent.slice(start + 1)) ? recent.slice(start) : "";
}

function createScreen(columns: number, rows: number, answer: (text: string) => void) {
  const screen = new headless.Terminal({
    allowProposedApi: true,
    cols: columns,
    logLevel: "off",
    rows,
    scrollback: SCROLLBACK_LINES,
  });
  const serializer = new SerializeAddon();
  screen.loadAddon(serializer);
  // Only the host answers a program's questions, because every open browser would send an answer of its own.
  screen.onData(answer);
  // The headless screen doesn't know the browser's background color, black. Programs pick readable colors by it.
  screen.parser.registerOscHandler(11, (data) => {
    if (data === "?") {
      answer("\x1b]11;rgb:0000/0000/0000\x1b\\");
    }
    return data === "?";
  });
  // xterm.js misses that the window has got smaller before a full-screen program starts, and throws later.
  screen.buffer.onBufferChange(({ type }) => {
    if (type === "alternate") {
      screen.resize(screen.cols, screen.rows + 1);
      screen.resize(screen.cols, screen.rows - 1);
    }
  });
  for (const prefix of [undefined, "?"]) {
    // Skips an erase above the cursor in the last cell, where xterm.js can throw, which would end the host.
    screen.parser.registerCsiHandler({ prefix, final: "J" }, ([mode]) => {
      const { cursorX, cursorY, length } = screen.buffer.active;
      return mode === 1 && cursorX >= screen.cols - 1 && cursorY === length - 1;
    });
  }
  for (const final of ["L", "M", "S", "T", "b", "I", "Z"]) {
    // Skips a count above the screen's size, which no program needs. xterm.js can take minutes for one.
    screen.parser.registerCsiHandler({ final }, ([count]) => {
      const size = "LMST".includes(final) ? screen.rows : screen.cols;
      return typeof count === "number" && count > size;
    });
  }
  return { screen, serializer };
}

function isRunning(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

function loginShell(): string {
  try {
    return userInfo().shell ?? "/bin/sh";
  } catch {
    // The user has no entry in /etc/passwd, as in a container started with `--user`.
    return "/bin/sh";
  }
}
