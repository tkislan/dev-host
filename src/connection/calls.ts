import type {
  DirectoryListing,
  FailureReason,
  HostResponse,
  ReadFileResult,
  SessionList,
  SessionTranscript,
  StartedSession,
} from "../protocol/host-response.schema.d.ts";
import type { ServerRequest } from "../protocol/server-request.schema.d.ts";
import { parseCall, type IncomingCall } from "./incoming.ts";
import { FailedOperation, type IFilesHandler, type ISessionsHandler } from "./types.ts";

// Above the answer with a file of 2 MiB, which is about 2.7 MiB of base64.
const MAX_ANSWER_BYTES = 4 * 1024 * 1024;
const FAILED_OPERATION_CODE = 1;
const UNKNOWN_CALL_CODE = -32601;

/**
 * Answers the call in one message's data, if there is one. Rejects with a handler's error that isn't a
 * `FailedOperation`.
 */
export async function answerCall(
  socket: WebSocket,
  files: IFilesHandler,
  sessions: ISessionsHandler,
  data: unknown,
): Promise<void> {
  const call = typeof data === "string" ? parseCall(data) : undefined;
  if (call === undefined) {
    return;
  }
  let text = JSON.stringify(await respond(files, sessions, call), toWellFormed);
  if (Buffer.byteLength(text) > MAX_ANSWER_BYTES) {
    text = JSON.stringify(failure(call.id, "tooLarge", "The answer is above 4 MiB"));
  }
  socket.send(text);
}

// Pi stores half of an emoji where a tool cut a string, and the app can't parse a message that contains one.
function toWellFormed(_key: string, value: unknown): unknown {
  return typeof value === "string" ? value.toWellFormed() : value;
}

async function respond(
  files: IFilesHandler,
  sessions: ISessionsHandler,
  { id, request }: IncomingCall,
): Promise<HostResponse> {
  if (request === undefined) {
    const message = "Unknown method, or params that don't match it";
    return { jsonrpc: "2.0", id, error: { code: UNKNOWN_CALL_CODE, message } };
  }
  try {
    return { jsonrpc: "2.0", id, result: await carryOut(files, sessions, request) };
  } catch (error) {
    if (!(error instanceof FailedOperation)) {
      throw error;
    }
    return failure(id, error.reason, error.message);
  }
}

function failure(id: number, reason: FailureReason, message: string): HostResponse {
  return { jsonrpc: "2.0", id, error: { code: FAILED_OPERATION_CODE, message, data: reason } };
}

function carryOut(
  files: IFilesHandler,
  sessions: ISessionsHandler,
  request: ServerRequest,
): Promise<
  DirectoryListing | ReadFileResult | StartedSession | SessionList | SessionTranscript | null
> {
  switch (request.method) {
    case "listDirectory":
      return files.listDirectory(request.params);
    case "readFile":
      return files.readFile(request.params);
    case "writeFile":
      return files.writeFile(request.params);
    case "deleteFile":
      return files.deleteFile(request.params);
    case "createDirectory":
      return files.createDirectory(request.params);
    case "deleteDirectory":
      return files.deleteDirectory(request.params);
    case "startSession":
      return sessions.startSession(request.params);
    case "listSessions":
      return sessions.listSessions();
    case "readSession":
      return sessions.readSession(request.params);
    default:
      request satisfies never;
      throw new FailedOperation("other", "Unknown request method");
  }
}
