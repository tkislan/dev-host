import type { EventEmitter } from "node:events";
import type { HostNotification, Registration } from "../protocol/host-notification.schema.d.ts";
import type { DirectoryListing, FailureReason } from "../protocol/host-response.schema.d.ts";
import type { ServerRequest } from "../protocol/server-request.schema.d.ts";

/** The largest content of a call or an answer, and the largest text answer. */
export const MAX_CONTENT_BYTES = 5 * 1024 * 1024;

export interface IConnectionOptions {
  url: URL;
  apiKey: string;
  registration: Registration;
  /** How long the server has to confirm the registration, from the start of a connection attempt. */
  registrationTimeoutMs: number;
  retryDelayMs: number;
  /** How long content may wait for its next piece, or for a confirmation, before the host drops it. */
  contentTimeoutMs: number;
}
export const IConnectionOptions = Symbol("IConnectionOptions");

export type CallMethod = ServerRequest["method"];
export type CallParams = { [Request in ServerRequest as Request["method"]]: Request["params"] };

/** A `Buffer` is sent as the answer's content, anything else as its `result`. */
export interface CallResults {
  listDirectory: DirectoryListing;
  readFile: Buffer;
  writeFile: null;
  deleteFile: null;
  createDirectory: null;
  deleteDirectory: null;
}

/** `content` is what the call carried, and empty for a method without content. */
export type CallHandler<Method extends CallMethod> = (
  params: CallParams[Method],
  content: Buffer,
) => Promise<CallResults[Method]>;

export type CallHandlers = { [Method in CallMethod]?: CallHandler<Method> };

/** What a handler throws for a failure that the server is told about. */
export class CallError extends Error {
  readonly reason: FailureReason;

  constructor(reason: FailureReason, message: string) {
    super(message);
    this.reason = reason;
  }
}

export interface IAppConnection {
  /** Emits `registered` each time the app confirms a registration, so also after every reconnect. */
  readonly events: EventEmitter<{ registered: [] }>;
  /** Drops the message unless the host is registered. */
  send(message: HostNotification): void;
  /** A `CallError` from `handler` is sent to the server, and any other error ends the host. */
  handle<Method extends CallMethod>(method: Method, handler: CallHandler<Method>): void;
}
export const IAppConnection = Symbol("IAppConnection");
