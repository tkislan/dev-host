import { SessionManager } from "@earendil-works/pi-coding-agent";
import type { IHostService } from "../common/types.ts";
import type { IConfig } from "../config/config.ts";
import { FailedOperation, type ISessionsHandler } from "../connection/types.ts";
import type {
  SessionList,
  SessionTranscript,
  StartedSession,
} from "../protocol/host-response.schema.d.ts";
import type { SessionParams, StartSessionParams } from "../protocol/server-request.schema.d.ts";
import { toTranscript } from "./transcript.ts";
import type { ISession, ISessionFactory } from "./types.ts";

const MAX_TITLE_LENGTH = 200;

export class PiSessions implements ISessionsHandler, IHostService {
  private readonly directory: string;
  private readonly factory: ISessionFactory;
  private readonly config: IConfig;
  private readonly sessions = new Map<string, ISession>();
  private disposed = false;

  constructor(directory: string, factory: ISessionFactory, config: IConfig) {
    this.directory = directory;
    this.factory = factory;
    this.config = config;
  }

  activate(): void {}

  async dispose(): Promise<void> {
    this.disposed = true;
    await Promise.all([...this.sessions.values()].map((session) => session.stop()));
  }

  async startSession({ prompt }: StartSessionParams): Promise<StartedSession> {
    if (this.disposed) {
      throw new FailedOperation("other", "The host is stopping");
    }
    const session = this.factory.create({
      directory: this.directory,
      prompt,
      onEnded: (ended) => {
        this.sessions.delete(ended.id);
      },
    });
    this.sessions.set(session.id, session);
    try {
      await session.start();
    } catch (error) {
      throw new FailedOperation("other", error instanceof Error ? error.message : String(error));
    }
    return { id: session.id };
  }

  async listSessions(): Promise<SessionList> {
    // Looked up before Pi's store: a session that Pi stores and that ends meanwhile would be in neither.
    const running = [...this.sessions.values()].filter(({ state }) => state === "running");
    const stored = await SessionManager.list(this.directory, this.config.pi.sessionDirectory);
    const storedIds = new Set(stored.map(({ id }) => id));
    const listed = [
      ...stored.map(({ id, firstMessage, modified }) => ({ id, title: firstMessage, modified })),
      // Pi stores a session only some time after it has accepted the prompt.
      ...running
        .filter(({ id }) => !storedIds.has(id))
        .map(({ id, prompt, startedAt }) => ({ id, title: prompt, modified: startedAt })),
    ];
    listed.sort((a, b) => b.modified.getTime() - a.modified.getTime());
    return {
      sessions: listed.map(({ id, title, modified }) => ({
        id,
        title: title.slice(0, MAX_TITLE_LENGTH),
        modifiedAt: modified.toISOString(),
        running: this.sessions.get(id)?.state === "running",
      })),
    };
  }

  async readSession({ id }: SessionParams): Promise<SessionTranscript> {
    const session = this.sessions.get(id);
    if (session?.state === "running") {
      return { running: true, entries: toTranscript(session.entries()) };
    }
    const stored = openStoredSession(this.directory, id, this.config.pi.sessionDirectory);
    return { running: false, entries: toTranscript(stored.getBranch()) };
  }
}

function openStoredSession(
  directory: string,
  id: string,
  sessionDirectory: string | undefined,
): SessionManager {
  const path = SessionManager.findById(directory, id, sessionDirectory);
  if (path === undefined) {
    throw new FailedOperation("notFound", `There is no session ${id}`);
  }
  return SessionManager.open(path);
}
