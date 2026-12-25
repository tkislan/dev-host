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
import type { IHostService } from "../common/types.ts";
import {
  CallError,
  MAX_CONTENT_BYTES,
  type CallHandler,
  type CallMethod,
  type IAppConnection,
} from "../connection/types.ts";
import type {
  DirectoryListing,
  EntryKind,
  FailureReason,
} from "../protocol/host-response.schema.d.ts";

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
 * Carries out the server's file operations one at a time, in the order their handlers are called, because two writes to
 * a file at once can leave a mix of both.
 */
export class FileService implements IHostService {
  private readonly app: IAppConnection;
  private turn: Promise<unknown> = Promise.resolve();

  constructor(app: IAppConnection) {
    this.app = app;
  }

  activate(): void {
    this.handle("listDirectory", ({ path }) => listEntries(path));
    this.handle("readFile", ({ path }) => readRegularFile(path));
    this.handle("writeFile", ({ path }, content) => writeRegularFile(path, content));
    this.handle("deleteFile", async ({ path }) => {
      await unlink(path);
      return null;
    });
    this.handle("createDirectory", async ({ path, recursive }) => {
      await mkdir(path, { recursive });
      return null;
    });
    this.handle("deleteDirectory", ({ path, recursive }) => removeDirectory(path, recursive));
  }

  async dispose(): Promise<void> {
    await this.turn;
  }

  private handle<Method extends CallMethod>(method: Method, operation: CallHandler<Method>): void {
    this.app.handle(method, (params, content) =>
      this.inTurn(() => withReason(() => operation(params, content))),
    );
  }

  private inTurn<Result>(operation: () => Promise<Result>): Promise<Result> {
    const done = this.turn.then(operation);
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
      throw new CallError(REASONS.get(error.code) ?? "other", error.message);
    }
    throw error;
  }
}

async function listEntries(path: string): Promise<DirectoryListing> {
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

async function readRegularFile(path: string): Promise<Buffer> {
  const stats = await stat(path);
  assertRegularFile(stats, path);
  if (stats.size > MAX_CONTENT_BYTES) {
    throw new CallError("tooLarge", `${path} is above 5 MiB`);
  }
  return await readFile(path);
}

async function writeRegularFile(path: string, content: Buffer): Promise<null> {
  const stats = await stat(path).catch((error: unknown) => {
    if (hasCode(error, "ENOENT")) {
      return undefined;
    }
    throw error;
  });
  if (stats !== undefined) {
    assertRegularFile(stats, path);
  }
  await writeFile(path, content);
  return null;
}

// Opening a FIFO blocks one of the threads that all file functions share, and the host can't exit meanwhile.
function assertRegularFile(stats: Stats, path: string): void {
  if (!stats.isFile()) {
    throw new CallError("wrongType", `${path} isn't a regular file`);
  }
}

async function removeDirectory(path: string, recursive: boolean): Promise<null> {
  // With a `/` at the end, `lstat` follows a link.
  const directory = path.replace(/(?<=[^/])\/+$/, "");
  const stats = await lstat(directory);
  if (!stats.isDirectory()) {
    throw new CallError("wrongType", `${path} isn't a directory`);
  }
  if (recursive) {
    await rm(directory, { recursive });
  } else {
    await rmdir(directory);
  }
  return null;
}
