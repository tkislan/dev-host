import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import {
  closeSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, mock, test } from "node:test";
import type {
  CallHandler,
  CallHandlers,
  CallMethod,
  CallParams,
  CallResults,
  IAppConnection,
} from "../src/connection/types.ts";
import { FileService } from "../src/files/file-service.ts";

const TIMEOUT = { timeout: 10_000 };

let root: string;
let handlers: CallHandlers;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "dev-host-files-"));
  handlers = {};
  const app: IAppConnection = {
    events: new EventEmitter(),
    send: mock.fn<IAppConnection["send"]>(),
    handle<Method extends CallMethod>(method: Method, handler: CallHandler<Method>) {
      const slot: { [Name in Method]?: CallHandler<Name> } = handlers;
      slot[method] = handler;
    },
  };
  new FileService(app).activate();
});

afterEach(() => {
  rmSync(root, { recursive: true });
});

await test(
  "lists a directory's entries without following links, also through a link to the directory",
  TIMEOUT,
  async () => {
    mkdirSync(inRoot("folder/inner"), { recursive: true });
    writeFileSync(inRoot("folder/file"), "");
    symlinkSync("inner", inRoot("folder/link"));
    execFileSync("mkfifo", [inRoot("folder/pipe")]);
    symlinkSync("folder", inRoot("to-folder"));

    const { entries } = await call("listDirectory", { path: inRoot("to-folder") });

    assert.deepEqual(
      entries.toSorted((a, b) => a.name.localeCompare(b.name)),
      [
        { name: "file", type: "file" },
        { name: "inner", type: "directory" },
        { name: "link", type: "symlink" },
        { name: "pipe", type: "other" },
      ],
    );
    await assert.rejects(call("listDirectory", { path: inRoot("missing") }), {
      reason: "notFound",
    });
    await assert.rejects(call("listDirectory", { path: inRoot("folder/file") }), {
      reason: "wrongType",
    });
    await assert.rejects(call("listDirectory", { path: inRoot("a\0b") }), { reason: "other" });
  },
);

await test(
  "writes and reads whole files through links, and creates no parent directory",
  TIMEOUT,
  async () => {
    symlinkSync("file", inRoot("link"));

    await call("writeFile", { path: inRoot("link"), content: "AP/+Cg==" });
    assert.deepEqual(readFileSync(inRoot("file")), Buffer.from([0x00, 0xff, 0xfe, 0x0a]));
    assert.deepEqual(await call("readFile", { path: inRoot("link") }), { content: "AP/+Cg==" });
    await write(inRoot("link"), "a");
    assert.equal(readFileSync(inRoot("file"), "utf8"), "a");
    assert(lstatSync(inRoot("link")).isSymbolicLink());

    await call("writeFile", { path: inRoot("empty"), content: "" });
    assert.equal(readFileSync(inRoot("empty"), "utf8"), "");
    assert.deepEqual(await call("readFile", { path: inRoot("empty") }), { content: "" });

    await assert.rejects(write(inRoot("missing/file"), "a"), { reason: "notFound" });
    assert(!existsSync(inRoot("missing")));
    await assert.rejects(call("readFile", { path: inRoot("missing") }), {
      reason: "notFound",
      message: /no such file or directory/,
    });
  },
);

await test(
  "refuses to read or write what isn't a regular file, without opening it",
  TIMEOUT,
  async (t) => {
    // Not under `root`, which is removed before `t.after` runs.
    const pipes = mkdtempSync(join(tmpdir(), "dev-host-pipe-"));
    const pipe = join(pipes, "pipe");
    execFileSync("mkfifo", [pipe]);
    t.after(() => {
      // Releases a call that opened the pipe, which would otherwise keep the test process alive.
      closeSync(openSync(pipe, constants.O_RDWR | constants.O_NONBLOCK));
      rmSync(pipes, { recursive: true });
    });

    for (const path of [pipe, "/dev/null"]) {
      await assert.rejects(call("readFile", { path }), { reason: "wrongType" }, `read ${path}`);
      await assert.rejects(write(path, "a"), { reason: "wrongType" }, `write ${path}`);
    }
  },
);

await test("writes and reads a file of 2 MiB, and none above that", TIMEOUT, async () => {
  const path = inRoot("file");
  await write(path, Buffer.alloc(2_097_152));
  assert.equal((await call("readFile", { path })).content.length, 2_796_204);

  truncateSync(path, 2_097_153);
  await assert.rejects(call("readFile", { path }), { reason: "tooLarge" });
  const larger = inRoot("larger");
  await assert.rejects(write(larger, Buffer.alloc(2_097_153)), { reason: "tooLarge" });
  assert(!existsSync(larger));
});

await test("deletes a file, and a link instead of its target", TIMEOUT, async () => {
  writeFileSync(inRoot("target"), "");
  symlinkSync("target", inRoot("link"));
  mkdirSync(inRoot("folder"));

  await call("deleteFile", { path: inRoot("link") });
  assert.deepEqual(readdirSync(root).toSorted(), ["folder", "target"]);
  await call("deleteFile", { path: inRoot("target") });
  assert.deepEqual(readdirSync(root), ["folder"]);

  await assert.rejects(call("deleteFile", { path: inRoot("target") }), { reason: "notFound" });
  await assert.rejects(call("deleteFile", { path: inRoot("folder") }), { reason: "wrongType" });
});

await test(
  "creates a directory, and missing parents or an existing one only when recursive",
  TIMEOUT,
  async () => {
    const nested = inRoot("parent/child");
    await assert.rejects(call("createDirectory", { path: nested, recursive: false }), {
      reason: "notFound",
    });
    assert.deepEqual(readdirSync(root), []);

    await call("createDirectory", { path: nested, recursive: true });
    await call("createDirectory", { path: nested, recursive: true });
    await call("createDirectory", { path: inRoot("single"), recursive: false });

    assert(statSync(nested).isDirectory());
    assert(statSync(inRoot("single")).isDirectory());
    await assert.rejects(call("createDirectory", { path: nested, recursive: false }), {
      reason: "alreadyExists",
    });
  },
);

await test(
  "deletes a directory with contents only when recursive, and follows no link inside it",
  TIMEOUT,
  async () => {
    mkdirSync(inRoot("kept"));
    writeFileSync(inRoot("kept/file"), "");
    mkdirSync(inRoot("folder"));
    symlinkSync("../kept", inRoot("folder/link"));
    mkdirSync(inRoot("empty"));

    await call("deleteDirectory", { path: inRoot("empty/"), recursive: false });
    await assert.rejects(call("deleteDirectory", { path: inRoot("folder"), recursive: false }), {
      reason: "notEmpty",
    });
    await call("deleteDirectory", { path: inRoot("folder"), recursive: true });

    assert.deepEqual(readdirSync(root), ["kept"]);
    assert.deepEqual(readdirSync(inRoot("kept")), ["file"]);
  },
);

await test(
  "refuses to delete a link or a file as a directory, also a link written with a / at the end",
  TIMEOUT,
  async () => {
    mkdirSync(inRoot("target"));
    writeFileSync(inRoot("target/file"), "");
    symlinkSync("target", inRoot("link"));
    writeFileSync(inRoot("file"), "");

    for (const name of ["link", "link/", "link//", "file"]) {
      await assert.rejects(
        call("deleteDirectory", { path: inRoot(name), recursive: true }),
        { reason: "wrongType" },
        name,
      );
    }

    assert.deepEqual(readdirSync(root).toSorted(), ["file", "link", "target"]);
    assert.deepEqual(readdirSync(inRoot("target")), ["file"]);
  },
);

await test(
  "reports a path that the user may not reach as permissionDenied",
  { ...TIMEOUT, skip: process.getuid?.() === 0 && "The superuser reaches every path" },
  async () => {
    writeFileSync(inRoot("locked"), "", { mode: 0 });

    await assert.rejects(call("readFile", { path: inRoot("locked") }), {
      reason: "permissionDenied",
    });
  },
);

await test(
  "carries out one operation at a time, in the order of the calls, also after one that failed",
  TIMEOUT,
  async () => {
    const large = Buffer.alloc(2_097_152, "a");
    writeFileSync(inRoot("file"), "old");
    symlinkSync("file", inRoot("link"));

    const failed = call("readFile", { path: inRoot("missing") });
    const first = write(inRoot("file"), large);
    const read = call("readFile", { path: inRoot("link") });
    const last = write(inRoot("file"), "last");

    await assert.rejects(failed, { reason: "notFound" });
    const { content } = await read;
    assert(
      Buffer.from(content, "base64").equals(large),
      "The read didn't follow the write before it",
    );
    await Promise.all([first, last]);
    assert.equal(readFileSync(inRoot("file"), "utf8"), "last");
  },
);

function inRoot(name: string): string {
  return `${root}/${name}`;
}

function call<Method extends CallMethod>(
  method: Method,
  params: CallParams[Method],
): Promise<CallResults[Method]> {
  const handler = handlers[method];
  assert(handler !== undefined, `No handler for ${method}`);
  return handler(params);
}

function write(path: string, content: string | Buffer): Promise<null> {
  return call("writeFile", { path, content: Buffer.from(content).toString("base64") });
}
