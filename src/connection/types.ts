import type { EventEmitter } from "node:events";
import type { HostNotification } from "../protocol/host-notification.schema.d.ts";
import type {
  DirectoryListing,
  FailureReason,
  GitBranchList,
  GitChanges,
  GitCheckoutResult,
  GitStashList,
  PullRequest,
  ReadFileResult,
  SessionList,
  SessionTranscript,
  StartedSession,
} from "../protocol/host-response.schema.d.ts";
import type { ServerNotification } from "../protocol/server-notification.schema.d.ts";
import type {
  GitCheckoutParams,
  GitCommitParams,
  GitDirectoryParams,
  GitPathsParams,
  GitStashParams,
  PathParams,
  RecursiveParams,
  SendPromptParams,
  SessionParams,
  StartSessionParams,
  WriteFileParams,
} from "../protocol/server-request.schema.d.ts";

export interface IConnectionOptions {
  hostname: string;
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
  /** Finishes once Pi has accepted the prompt. */
  startSession(params: StartSessionParams): Promise<StartedSession>;
  /** Finishes once Pi has queued the prompt or started a run with it. Continues a session that has ended. */
  sendPrompt(params: SendPromptParams): Promise<null>;
  listSessions(): Promise<SessionList>;
  readSession(params: SessionParams): Promise<SessionTranscript>;
}
export const ISessionsHandler = Symbol("ISessionsHandler");

/** Its functions fail as those of `IFilesHandler` do. */
export interface IGitHandler {
  listChanges(params: GitDirectoryParams): Promise<GitChanges>;
  listBranches(params: GitDirectoryParams): Promise<GitBranchList>;
  stage(params: GitPathsParams): Promise<null>;
  unstage(params: GitPathsParams): Promise<null>;
  reject(params: GitPathsParams): Promise<null>;
  commit(params: GitCommitParams): Promise<null>;
  pull(params: GitDirectoryParams): Promise<null>;
  push(params: GitDirectoryParams): Promise<null>;
  sync(params: GitDirectoryParams): Promise<null>;
  checkout(params: GitCheckoutParams): Promise<GitCheckoutResult>;
  listStash(params: GitDirectoryParams): Promise<GitStashList>;
  dropStash(params: GitStashParams): Promise<null>;
  restoreStash(params: GitStashParams): Promise<null>;
}
export const IGitHandler = Symbol("IGitHandler");

/** Its functions fail as those of `IFilesHandler` do. */
export interface IGitHubHandler {
  /** Finishes with null when there is no pull request, or none can be read. */
  readPullRequest(params: GitDirectoryParams): Promise<PullRequest | null>;
}
export const IGitHubHandler = Symbol("IGitHubHandler");

export interface IAppConnection {
  /**
   * Emits `registered` each time the app confirms a registration, so also after every reconnect, and `notification`
   * for each message that asks for no answer.
   */
  readonly events: EventEmitter<{ registered: []; notification: [ServerNotification] }>;
  /** What `send` has taken and the system hasn't yet. 0 while the host isn't registered. */
  readonly unsentBytes: number;
  /** Drops the message unless the host is registered. */
  send(message: HostNotification): void;
}
export const IAppConnection = Symbol("IAppConnection");
