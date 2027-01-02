import { createHash } from "node:crypto";
import type { Dirent, Stats } from "node:fs";
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  rm,
  rmdir,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { hasCode } from "../common/has-code.ts";
import { FailedOperation, type IFilesHandler } from "../connection/types.ts";
import type {
  DirectoryListing,
  EntryKind,
  FailureReason,
  ReadFileResult,
} from "../protocol/host-response.schema.d.ts";
import type {
  PathParams,
  RecursiveParams,
  WriteFileParams,
} from "../protocol/server-message.schema.d.ts";

// The app has the same limit.
const MAX_CONTENT_BYTES = 2 * 1024 * 1024;

const REASONS = new Map<string, FailureReason>([
  ["ENOENT", "notFound"],
  ["EEXIST", "alreadyExists"],
  ["ENOTEMPTY", "notEmpty"],
  ["EISDIR", "wrongType"],
  ["ENOTDIR", "wrongType"],
  ["EACCES", "permissionDenied"],
  ["EPERM", "permissionDenied"],
]);

/**
 * Carries out the server's file operations one at a time, in the order of the calls, because two writes to a file at
 * once can leave a mix of both.
 */
export class FileService implements IFilesHandler {
  private turn: Promise<unknown> = Promise.resolve();

  listDirectory({ path }: PathParams): Promise<DirectoryListing> {
    return this.inTurn(() => listDirectory(path));
  }

  readFile({ path }: PathParams): Promise<ReadFileResult> {
    return this.inTurn(() => readRegularFile(path));
  }

  writeFile(params: WriteFileParams): Promise<null> {
    return this.inTurn(() => writeRegularFile(params));
  }

  deleteFile({ path }: PathParams): Promise<null> {
    return this.inTurn(async () => {
      await unlink(path);
      return null;
    });
  }

  createDirectory({ path, recursive }: RecursiveParams): Promise<null> {
    return this.inTurn(async () => {
      await mkdir(path, { recursive });
      return null;
    });
  }

  deleteDirectory({ path, recursive }: RecursiveParams): Promise<null> {
    return this.inTurn(() => deleteDirectory(path, recursive));
  }

  private inTurn<Result>(operation: () => Promise<Result>): Promise<Result> {
    const done = this.turn.then(() => withReason(operation));
    this.turn = done.then(
      () => {},
      () => {},
    );
    return done;
  }
}

async function withReason<Result>(operation: () => Promise<Result>): Promise<Result> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof Error && "code" in error && typeof error.code === "string") {
      throw new FailedOperation(REASONS.get(error.code) ?? "other", error.message);
    }
    throw error;
  }
}

async function listDirectory(path: string): Promise<DirectoryListing> {
  const entries = await readdir(path, { withFileTypes: true });
  return { entries: entries.map((entry) => ({ name: entry.name, type: kindOf(entry) })) };
}

function kindOf(entry: Dirent): EntryKind {
  if (entry.isFile()) {
    return "file";
  }
  if (entry.isDirectory()) {
    return "directory";
  }
  return entry.isSymbolicLink() ? "symlink" : "other";
}

async function readRegularFile(path: string): Promise<ReadFileResult> {
  const stats = await stat(path);
  assertRegularFile(stats, path);
  if (stats.size > MAX_CONTENT_BYTES) {
    throw new FailedOperation("tooLarge", `${path} is above 2 MiB`);
  }
  return { content: await readFile(path, "base64") };
}

async function writeRegularFile({ path, content, expectedSha256 }: WriteFileParams): Promise<null> {
  if (Buffer.byteLength(content, "base64") > MAX_CONTENT_BYTES) {
    throw new FailedOperation("tooLarge", "The content is above 2 MiB");
  }
  const stats = await stat(path).catch((error: unknown) => {
    if (hasCode(error, "ENOENT")) {
      return undefined;
    }
    throw error;
  });
  if (stats !== undefined) {
    assertRegularFile(stats, path);
  }
  const newContent = Buffer.from(content, "base64");
  if (expectedSha256 !== undefined) {
    if (stats === undefined || stats.size > MAX_CONTENT_BYTES) {
      throw changed(path);
    }
    const currentContent = await readFile(path);
    // The answer to an earlier call with the same content can get lost.
    if (currentContent.equals(newContent)) {
      return null;
    }
    if (createHash("sha256").update(currentContent).digest("base64") !== expectedSha256) {
      throw changed(path);
    }
  }
  await writeFile(path, newContent);
  return null;
}

function changed(path: string): FailedOperation {
  return new FailedOperation("changed", `${path} is gone or has other content than expected`);
}

// Opening a FIFO blocks one of the threads that all file functions share, and the host can't exit meanwhile.
function assertRegularFile(stats: Stats, path: string): void {
  if (!stats.isFile()) {
    throw new FailedOperation("wrongType", `${path} isn't a regular file`);
  }
}

async function deleteDirectory(path: string, recursive: boolean): Promise<null> {
  // With a `/` at the end, `lstat` follows a link.
  const directory = path.replace(/(?<=[^/])\/+$/, "");
  const stats = await lstat(directory);
  if (!stats.isDirectory()) {
    throw new FailedOperation("wrongType", `${path} isn't a directory`);
  }
  if (recursive) {
    await rm(directory, { recursive });
  } else {
    await rmdir(directory);
  }
  return null;
}
