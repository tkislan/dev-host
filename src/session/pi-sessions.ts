import { SessionManager } from "@earendil-works/pi-coding-agent";
import type { IHostService } from "../common/types.ts";
import type { IConfig } from "../config/config.ts";
import { FailedOperation, type ISessionsHandler } from "../connection/types.ts";
import type {
  SessionList,
  SessionTranscript,
  StartedSession,
} from "../protocol/host-response.schema.d.ts";
import type {
  SendPromptParams,
  SessionParams,
  StartSessionParams,
} from "../protocol/server-request.schema.d.ts";
import { toTranscript } from "./transcript.ts";
import type { ISession, ISessionFactory } from "./types.ts";

const MAX_TITLE_LENGTH = 200;

export class PiSessions implements ISessionsHandler, IHostService {
  private readonly directory: string;
  private readonly factory: ISessionFactory;
  private readonly config: IConfig;
  private readonly waitLimitMs: number;
  private readonly sessions = new Map<string, ISession>();
  private disposed = false;

  // The app gives up on a call after 60 seconds, and then can't tell whether the prompt arrived.
  constructor(directory: string, factory: ISessionFactory, config: IConfig, waitLimitMs = 50_000) {
    this.directory = directory;
    this.factory = factory;
    this.config = config;
    this.waitLimitMs = waitLimitMs;
  }

  activate(): void {}

  async dispose(): Promise<void> {
    this.disposed = true;
    await Promise.all([...this.sessions.values()].map((session) => session.stop()));
  }

  async startSession({ prompt }: StartSessionParams): Promise<StartedSession> {
    this.refuseWhileStopping();
    return { id: await this.startOrContinue(prompt) };
  }

  async sendPrompt({ id, prompt }: SendPromptParams): Promise<null> {
    await this.sendOrContinue(id, prompt, AbortSignal.timeout(this.waitLimitMs));
    return null;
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
      const entries = toTranscript(session.entries());
      return { running: true, entries, queued: session.queued() };
    }
    const stored = SessionManager.open(this.findStored(id));
    return { running: false, entries: toTranscript(stored.getBranch()), queued: [] };
  }

  private refuseWhileStopping(): void {
    if (this.disposed) {
      throw new FailedOperation("hostStopping", "The host is stopping");
    }
  }

  private async sendOrContinue(id: string, prompt: string, timeout: AbortSignal): Promise<void> {
    this.refuseWhileStopping();
    if (timeout.aborted) {
      const seconds = this.waitLimitMs / 1000;
      const message = `The session wasn't ready within ${seconds} seconds, so the prompt wasn't sent`;
      throw new FailedOperation("timedOut", message);
    }
    const session = this.sessions.get(id);
    if (session === undefined) {
      await this.startOrContinue(prompt, id);
    } else if (!(await reportRefusal(session.send(prompt, timeout)))) {
      // If the session has ended, another prompt may have continued it since.
      await this.sendOrContinue(id, prompt, timeout);
    }
  }

  private async startOrContinue(prompt: string, storedId?: string): Promise<string> {
    const session = this.factory.create({
      directory: this.directory,
      prompt,
      storedPath: storedId === undefined ? undefined : this.findStored(storedId),
      onEnded: (ended) => {
        this.sessions.delete(ended.id);
      },
    });
    this.sessions.set(session.id, session);
    await reportRefusal(session.start());
    return session.id;
  }

  private findStored(id: string): string {
    const path = SessionManager.findById(this.directory, id, this.config.pi.sessionDirectory);
    if (path === undefined) {
      throw new FailedOperation("notFound", `There is no session ${id}`);
    }
    return path;
  }
}

async function reportRefusal<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    throw new FailedOperation("other", error instanceof Error ? error.message : String(error));
  }
}
