import type { HostNotification } from "../protocol/host-notification.schema.d.ts";
import type { FailureReason, HostResponse } from "../protocol/host-response.schema.d.ts";
import type { ServerRequest } from "../protocol/server-request.schema.d.ts";
import { parseCall, parseServerNotification } from "./incoming.ts";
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
// Other messages wait behind everything sent before them, so only this much of an answer is unconfirmed at once.
const WINDOW_BYTES = 4 * PIECE_BYTES;
const FAILED_OPERATION_CODE = 1;
const UNKNOWN_CALL_CODE = -32601;

interface IncomingContent {
  request: ServerRequest;
  content: Buffer;
  received: number;
  timeout: NodeJS.Timeout;
}

interface OutgoingContent {
  confirmed: number;
  wake: () => void;
}

/** Answers the calls of one connection. */
export class ConnectionCalls {
  private readonly socket: WebSocket;
  private readonly handlers: CallHandlers;
  private readonly contentTimeoutMs: number;
  private readonly incoming = new Map<number, IncomingContent>();
  private readonly outgoing = new Map<number, OutgoingContent>();
  private ended = false;

  constructor(socket: WebSocket, handlers: CallHandlers, contentTimeoutMs: number) {
    this.socket = socket;
    this.handlers = handlers;
    this.contentTimeoutMs = contentTimeoutMs;
  }

  /**
   * Takes one message's data, binary data as an `ArrayBuffer`. Finishes once the answer to the call it completes, if
   * any, is sent or dropped, and rejects with a handler's error that isn't a `CallError`.
   */
  async receive(data: unknown): Promise<void> {
    if (typeof data === "string") {
      await this.receiveText(data);
    } else if (data instanceof ArrayBuffer) {
      await this.receivePiece(Buffer.from(data));
    }
  }

  /** Call it once the connection is gone: drops half-received and unsent content, and ends the timers. */
  end(): void {
    this.ended = true;
    for (const { timeout } of this.incoming.values()) {
      clearTimeout(timeout);
    }
    this.incoming.clear();
    for (const { wake } of this.outgoing.values()) {
      wake();
    }
  }

  private async receiveText(text: string): Promise<void> {
    const call = parseCall(text);
    if (call === undefined) {
      this.receiveNotification(text);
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
      const timeout = setTimeout(() => this.abandon(id), this.contentTimeoutMs);
      this.incoming.set(id, { request, content, received: 0, timeout });
    }
  }

  private receiveNotification(text: string): void {
    const notification = parseServerNotification(text);
    if (notification?.method !== "received") {
      return;
    }
    const { id, receivedSize } = notification.params;
    const transfer = this.outgoing.get(id);
    if (transfer !== undefined) {
      transfer.confirmed = Math.max(transfer.confirmed, receivedSize);
      transfer.wake();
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
      this.drop(id, call);
      this.sendFailure(id, "other", "More content arrived than the call announced");
      return;
    }
    call.content.set(piece, call.received);
    call.received += piece.length;
    call.timeout.refresh();
    this.confirm(id, call.received);
    if (call.received === call.content.length) {
      this.drop(id, call);
      await this.answer(call.request, call.content);
    }
  }

  private confirm(id: number, receivedSize: number): void {
    const params = { id, receivedSize };
    const message: HostNotification = { jsonrpc: "2.0", method: "received", params };
    this.socket.send(JSON.stringify(message));
  }

  private abandon(id: number): void {
    this.incoming.delete(id);
    this.sendFailure(id, "other", "The content stopped arriving");
  }

  private drop(id: number, { timeout }: IncomingContent): void {
    clearTimeout(timeout);
    this.incoming.delete(id);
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
    const transfer: OutgoingContent = { confirmed: 0, wake: () => {} };
    this.outgoing.set(id, transfer);
    let offset = 0;
    while (offset < content.length && !this.ended) {
      if (offset < transfer.confirmed + WINDOW_BYTES) {
        this.socket.send(Buffer.concat([header, content.subarray(offset, offset + PIECE_BYTES)]));
        offset += PIECE_BYTES;
      } else {
        const woken = Promise.withResolvers<boolean>();
        transfer.wake = () => woken.resolve(true);
        const timeout = setTimeout(() => woken.resolve(false), this.contentTimeoutMs);
        const wokenInTime = await woken.promise;
        clearTimeout(timeout);
        if (!wokenInTime) {
          break;
        }
      }
    }
    this.outgoing.delete(id);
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
