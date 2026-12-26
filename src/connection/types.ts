import type { EventEmitter } from "node:events";
import type { HostNotification, Registration } from "../protocol/host-notification.schema.d.ts";
import type {
  DirectoryListing,
  FailureReason,
  ReadFileResult,
  SessionList,
  SessionTranscript,
  StartedSession,
} from "../protocol/host-response.schema.d.ts";
import type {
  PathParams,
  RecursiveParams,
  SessionParams,
  StartSessionParams,
  WriteFileParams,
} from "../protocol/server-request.schema.d.ts";

export interface IConnectionOptions {
  url: URL;
  apiKey: string;
  registration: Registration;
  /** How long the server has to confirm the registration, from the start of a connection attempt. */
  registrationTimeoutMs: number;
  retryDelayMs: number;
}
export const IConnectionOptions = Symbol("IConnectionOptions");

/** What a handler throws for a failure that the server is told about. */
export class FailedOperation extends Error {
  readonly reason: FailureReason;

  constructor(reason: FailureReason, message: string) {
    super(message);
    this.reason = reason;
  }
}

/** A `FailedOperation` that a function throws is sent to the server, and any other error ends the host. */
export interface IFilesHandler {
  listDirectory(params: PathParams): Promise<DirectoryListing>;
  readFile(params: PathParams): Promise<ReadFileResult>;
  writeFile(params: WriteFileParams): Promise<null>;
  deleteFile(params: PathParams): Promise<null>;
  createDirectory(params: RecursiveParams): Promise<null>;
  deleteDirectory(params: RecursiveParams): Promise<null>;
}
export const IFilesHandler = Symbol("IFilesHandler");

/** Its functions fail as those of `IFilesHandler` do. */
export interface ISessionsHandler {
  /** Finishes once Pi has accepted the prompt, without waiting for the answer. */
  startSession(params: StartSessionParams): Promise<StartedSession>;
  listSessions(): Promise<SessionList>;
  readSession(params: SessionParams): Promise<SessionTranscript>;
}
export const ISessionsHandler = Symbol("ISessionsHandler");

export interface IAppConnection {
  /** Emits `registered` each time the app confirms a registration, so also after every reconnect. */
  readonly events: EventEmitter<{ registered: [] }>;
  /** Drops the message unless the host is registered. */
  send(message: HostNotification): void;
}
export const IAppConnection = Symbol("IAppConnection");
