import { setTimeout as delay } from "node:timers/promises";
import type { FailureReason, HostResponse } from "../protocol/host-response.schema.d.ts";
import type { ServerRequest } from "../protocol/server-request.schema.d.ts";
import { parseCall } from "./incoming.ts";
import {
  CallError,
  MAX_CONTENT_BYTES,
  type CallHandlers,
  type CallMethod,
  type CallParams,
  type CallResults,
} from "./types.ts";

const ID_BYTES = 4;
const PIECE_BYTES = 64 * 1024;
const DRAIN_POLL_MS = 1;
const FAILED_OPERATION_CODE = 1;
const UNKNOWN_CALL_CODE = -32601;

interface IncomingContent {
  request: ServerRequest;
  content: Buffer;
  received: number;
}

/** Answers the calls of one connection, whose unsent answers and half-received content are dropped when it ends. */
export class ConnectionCalls {
  private readonly socket: WebSocket;
  private readonly handlers: CallHandlers;
  private readonly incoming = new Map<number, IncomingContent>();

  constructor(socket: WebSocket, handlers: CallHandlers) {
    this.socket = socket;
    this.handlers = handlers;
  }

  /**
   * Takes one message's data, binary data as an `ArrayBuffer`. Finishes once the call it completes, if any, is
   * answered, and rejects with a handler's error that isn't a `CallError`.
   */
  async receive(data: unknown): Promise<void> {
    if (typeof data === "string") {
      await this.receiveCall(data);
    } else if (data instanceof ArrayBuffer) {
      await this.receivePiece(Buffer.from(data));
    }
  }

  private async receiveCall(text: string): Promise<void> {
    const call = parseCall(text);
    if (call === undefined) {
      return;
    }
    const { id, request } = call;
    if (request === undefined) {
      this.sendUnknownCall(id);
    } else if (request.method !== "writeFile" || request.params.contentSize === 0) {
      await this.answer(request, Buffer.alloc(0));
    } else if (request.params.contentSize > MAX_CONTENT_BYTES) {
      this.sendFailure(id, "tooLarge", "The content is above 5 MiB");
    } else {
      const content = Buffer.alloc(request.params.contentSize);
      this.incoming.set(id, { request, content, received: 0 });
    }
  }

  private async receivePiece(frame: Buffer): Promise<void> {
    if (frame.length < ID_BYTES) {
      return;
    }
    const id = frame.readUInt32BE();
    const call = this.incoming.get(id);
    if (call === undefined) {
      return;
    }
    const piece = frame.subarray(ID_BYTES);
    if (call.received + piece.length > call.content.length) {
      this.incoming.delete(id);
      this.sendFailure(id, "other", "More content arrived than the call announced");
      return;
    }
    call.content.set(piece, call.received);
    call.received += piece.length;
    if (call.received === call.content.length) {
      this.incoming.delete(id);
      await this.answer(call.request, call.content);
    }
  }

  private async answer(request: ServerRequest, content: Buffer): Promise<void> {
    const { id } = request;
    let result: CallResults[CallMethod] | undefined;
    try {
      result = await runHandler(this.handlers, request, content);
    } catch (error) {
      if (!(error instanceof CallError)) {
        throw error;
      }
      this.sendFailure(id, error.reason, error.message);
      return;
    }
    if (result === undefined) {
      this.sendUnknownCall(id);
    } else if (Buffer.isBuffer(result)) {
      this.send({ jsonrpc: "2.0", id, result: { contentSize: result.length } });
      await this.sendContent(id, result);
    } else {
      this.send({ jsonrpc: "2.0", id, result });
    }
  }

  private sendUnknownCall(id: number): void {
    const message = "Unknown method, or params that don't match it";
    this.send({ jsonrpc: "2.0", id, error: { code: UNKNOWN_CALL_CODE, message } });
  }

  private sendFailure(id: number, reason: FailureReason, message: string): void {
    const error = { code: FAILED_OPERATION_CODE, message, data: reason };
    this.send({ jsonrpc: "2.0", id, error });
  }

  private send(response: HostResponse): void {
    const text = JSON.stringify(response);
    if (Buffer.byteLength(text) > MAX_CONTENT_BYTES) {
      this.sendFailure(response.id, "tooLarge", "The answer is above 5 MiB");
    } else {
      this.socket.send(text);
    }
  }

  private async sendContent(id: number, content: Buffer): Promise<void> {
    const header = Buffer.alloc(ID_BYTES);
    header.writeUInt32BE(id);
    let offset = 0;
    while (offset < content.length && this.socket.readyState === WebSocket.OPEN) {
      // A queued piece delays every message sent after it, and a WebSocket has no event for an empty queue.
      if (this.socket.bufferedAmount > 0) {
        await delay(DRAIN_POLL_MS);
      } else {
        this.socket.send(Buffer.concat([header, content.subarray(offset, offset + PIECE_BYTES)]));
        offset += PIECE_BYTES;
      }
    }
  }
}

type Call<Method extends CallMethod> = {
  [Name in Method]: { method: Name; params: CallParams[Name] };
}[Method];

function runHandler<Method extends CallMethod>(
  handlers: CallHandlers,
  call: Call<Method>,
  content: Buffer,
): Promise<CallResults[Method]> | undefined {
  return handlers[call.method]?.(call.params, content);
}
