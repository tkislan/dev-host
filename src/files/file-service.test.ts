import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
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
import { afterEach, beforeEach, test } from "node:test";
import { FileService } from "./file-service.ts";

const TIMEOUT = { timeout: 10_000 };
const SHA256_OF_OLD = "y6BrVzb69n5UsHtWHq6UOV53TFF6fZEKVDaeEmPM+9Q=";

let root: string;
let files: FileService;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "dev-host-files-"));
  files = new FileService();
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

    const { entries } = await files.listDirectory({ path: inRoot("to-folder") });

    assert.deepEqual(
      entries.toSorted((a, b) => a.name.localeCompare(b.name)),
      [
        { name: "file", type: "file" },
        { name: "inner", type: "directory" },
        { name: "link", type: "symlink" },
        { name: "pipe", type: "other" },
      ],
    );
    await assert.rejects(files.listDirectory({ path: inRoot("missing") }), {
      reason: "notFound",
    });
    await assert.rejects(files.listDirectory({ path: inRoot("folder/file") }), {
      reason: "wrongType",
    });
    await assert.rejects(files.listDirectory({ path: inRoot("a\0b") }), { reason: "other" });
  },
);

await test(
  "writes and reads whole files through links, and creates no parent directory",
  TIMEOUT,
  async () => {
    symlinkSync("file", inRoot("link"));

    await files.writeFile({ path: inRoot("link"), content: "AP/+Cg==" });
    assert.deepEqual(readFileSync(inRoot("file")), Buffer.from([0x00, 0xff, 0xfe, 0x0a]));
    assert.deepEqual(await files.readFile({ path: inRoot("link") }), { content: "AP/+Cg==" });
    await write(inRoot("link"), "a");
    assert.equal(readFileSync(inRoot("file"), "utf8"), "a");
    assert(lstatSync(inRoot("link")).isSymbolicLink());

    await files.writeFile({ path: inRoot("empty"), content: "" });
    assert.equal(readFileSync(inRoot("empty"), "utf8"), "");
    assert.deepEqual(await files.readFile({ path: inRoot("empty") }), { content: "" });

    await assert.rejects(write(inRoot("missing/file"), "a"), { reason: "notFound" });
    assert(!existsSync(inRoot("missing")));
    await assert.rejects(files.readFile({ path: inRoot("missing") }), {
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
      await assert.rejects(files.readFile({ path }), { reason: "wrongType" }, `read ${path}`);
      await assert.rejects(write(path, "a"), { reason: "wrongType" }, `write ${path}`);
      await assert.rejects(
        write(path, "a", SHA256_OF_OLD),
        { reason: "wrongType" },
        `compare ${path}`,
      );
    }
  },
);

await test("writes and reads a file of 2 MiB, and none above that", TIMEOUT, async () => {
  const path = inRoot("file");
  await write(path, Buffer.alloc(2_097_152));
  assert.equal((await files.readFile({ path })).content.length, 2_796_204);
  await write(path, "a", sha256(Buffer.alloc(2_097_152)));
  assert.equal(readFileSync(path, "utf8"), "a");

  truncateSync(path, 0);
  truncateSync(path, 2_097_153);
  await assert.rejects(files.readFile({ path }), { reason: "tooLarge" });
  await assert.rejects(write(path, "a", sha256(Buffer.alloc(2_097_153))), { reason: "changed" });
  assert.equal(statSync(path).size, 2_097_153);
  await write(path, "a");
  assert.equal(readFileSync(path, "utf8"), "a");
  const larger = inRoot("larger");
  await assert.rejects(write(larger, Buffer.alloc(2_097_153)), { reason: "tooLarge" });
  assert(!existsSync(larger));
});

await test(
  "replaces a file only while it has the expected content, and accepts the same write again",
  TIMEOUT,
  async () => {
    const path = inRoot("file");
    writeFileSync(path, "old");

    await Promise.all([
      write(path, "first", SHA256_OF_OLD),
      assert.rejects(write(path, "second", SHA256_OF_OLD), { reason: "changed" }),
    ]);
    assert.equal(readFileSync(path, "utf8"), "first");
    await write(path, "first", SHA256_OF_OLD);

    rmSync(path);
    await assert.rejects(write(path, "first", SHA256_OF_OLD), { reason: "changed" });
    assert.deepEqual(readdirSync(root), []);
  },
);

await test("deletes a file, and a link instead of its target", TIMEOUT, async () => {
  writeFileSync(inRoot("target"), "");
  symlinkSync("target", inRoot("link"));
  mkdirSync(inRoot("folder"));

  await files.deleteFile({ path: inRoot("link") });
  assert.deepEqual(readdirSync(root).toSorted(), ["folder", "target"]);
  await files.deleteFile({ path: inRoot("target") });
  assert.deepEqual(readdirSync(root), ["folder"]);

  await assert.rejects(files.deleteFile({ path: inRoot("target") }), { reason: "notFound" });
  await assert.rejects(files.deleteFile({ path: inRoot("folder") }), { reason: "wrongType" });
});

await test(
  "creates a directory, and missing parents or an existing one only when recursive",
  TIMEOUT,
  async () => {
    const nested = inRoot("parent/child");
    await assert.rejects(files.createDirectory({ path: nested, recursive: false }), {
      reason: "notFound",
    });
    assert.deepEqual(readdirSync(root), []);

    await files.createDirectory({ path: nested, recursive: true });
    await files.createDirectory({ path: nested, recursive: true });
    await files.createDirectory({ path: inRoot("single"), recursive: false });

    assert(statSync(nested).isDirectory());
    assert(statSync(inRoot("single")).isDirectory());
    await assert.rejects(files.createDirectory({ path: nested, recursive: false }), {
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

    await files.deleteDirectory({ path: inRoot("empty/"), recursive: false });
    await assert.rejects(files.deleteDirectory({ path: inRoot("folder"), recursive: false }), {
      reason: "notEmpty",
    });
    await files.deleteDirectory({ path: inRoot("folder"), recursive: true });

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
        files.deleteDirectory({ path: inRoot(name), recursive: true }),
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

    await assert.rejects(files.readFile({ path: inRoot("locked") }), {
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

    const failed = files.readFile({ path: inRoot("missing") });
    const first = write(inRoot("file"), large);
    const read = files.readFile({ path: inRoot("link") });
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

function sha256(content: Buffer): string {
  return createHash("sha256").update(content).digest("base64");
}

function write(path: string, content: string | Buffer, expectedSha256?: string): Promise<null> {
  return files.writeFile({
    path,
    content: Buffer.from(content).toString("base64"),
    expectedSha256,
  });
}
