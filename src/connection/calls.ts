import type { FailureReason, HostResponse } from "../protocol/host-response.schema.d.ts";
import { parseCall, type IncomingCall } from "./incoming.ts";
import {
  FailedOperation,
  type CallHandlers,
  type CallMethod,
  type CallParams,
  type CallResults,
} from "./types.ts";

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
  handlers: CallHandlers,
  data: unknown,
): Promise<void> {
  const call = typeof data === "string" ? parseCall(data) : undefined;
  if (call === undefined) {
    return;
  }
  let text = JSON.stringify(await respond(handlers, call));
  if (Buffer.byteLength(text) > MAX_ANSWER_BYTES) {
    text = JSON.stringify(failure(call.id, "tooLarge", "The answer is above 4 MiB"));
  }
  socket.send(text);
}

async function respond(
  handlers: CallHandlers,
  { id, request }: IncomingCall,
): Promise<HostResponse> {
  let result: CallResults[CallMethod] | undefined;
  try {
    result = request === undefined ? undefined : await runHandler(handlers, request);
  } catch (error) {
    if (!(error instanceof FailedOperation)) {
      throw error;
    }
    return failure(id, error.reason, error.message);
  }
  if (result === undefined) {
    const message = "Unknown method, or params that don't match it";
    return { jsonrpc: "2.0", id, error: { code: UNKNOWN_CALL_CODE, message } };
  }
  return { jsonrpc: "2.0", id, result };
}

function failure(id: number, reason: FailureReason, message: string): HostResponse {
  return { jsonrpc: "2.0", id, error: { code: FAILED_OPERATION_CODE, message, data: reason } };
}

type Call<Method extends CallMethod> = {
  [Name in Method]: { method: Name; params: CallParams[Name] };
}[Method];

function runHandler<Method extends CallMethod>(
  handlers: CallHandlers,
  call: Call<Method>,
): Promise<CallResults[Method]> | undefined {
  return handlers[call.method]?.(call.params);
}
