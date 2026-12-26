import {
  createAgentSessionFromServices,
  createAgentSessionRuntime,
  createAgentSessionServices,
  getAgentDir,
  ProjectTrustStore,
  SessionManager,
  SettingsManager,
  type AgentSession,
  type AgentSessionRuntime,
  type CreateAgentSessionRuntimeFactory,
} from "@earendil-works/pi-coding-agent";
import type { IHostService } from "../common/types.ts";
import { FailedOperation, type ISessionsHandler } from "../connection/types.ts";
import type {
  SessionList,
  SessionTranscript,
  StartedSession,
} from "../protocol/host-response.schema.d.ts";
import type { SessionParams, StartSessionParams } from "../protocol/server-request.schema.d.ts";
import { toTranscript } from "./transcript.ts";

const MAX_TITLE_LENGTH = 200;

interface RunningSession {
  session: AgentSession;
  ended: Promise<void>;
}

export class PiSessions implements ISessionsHandler, IHostService {
  private readonly directory: string;
  private readonly running = new Map<string, RunningSession>();
  private starting: Promise<unknown> = Promise.resolve();

  constructor(directory: string) {
    this.directory = directory;
  }

  activate(): void {}

  async dispose(): Promise<void> {
    // Until Pi has accepted a session's prompt, `abort()` may have no effect.
    await this.starting;
    await Promise.all(
      [...this.running.values()].flatMap(({ session, ended }) => [session.abort(), ended]),
    );
  }

  startSession({ prompt }: StartSessionParams): Promise<StartedSession> {
    const started = this.start(prompt).catch((error: unknown) => {
      throw new FailedOperation("other", error instanceof Error ? error.message : String(error));
    });
    this.starting = Promise.allSettled([this.starting, started]).then(() => {});
    return started;
  }

  async listSessions(): Promise<SessionList> {
    const sessions = await SessionManager.list(this.directory);
    return {
      sessions: sessions.map(({ id, firstMessage, modified }) => ({
        id,
        title: firstMessage.slice(0, MAX_TITLE_LENGTH),
        modifiedAt: modified.toISOString(),
        running: this.running.has(id),
      })),
    };
  }

  async readSession({ id }: SessionParams): Promise<SessionTranscript> {
    const running = this.running.get(id);
    const manager = running?.session.sessionManager ?? openStoredSession(this.directory, id);
    return { running: running !== undefined, entries: toTranscript(manager.getBranch()) };
  }

  private async start(prompt: string): Promise<StartedSession> {
    const runtime = await createRuntime(this.directory);
    const { session } = runtime;
    const started = Promise.withResolvers<boolean>();
    let run: Promise<void>;
    try {
      await session.bindExtensions({});
      run = session.prompt(prompt, {
        expandPromptTemplates: false,
        preflightResult: (disposition) => started.resolve(disposition === "started"),
      });
      if ((await Promise.race([started.promise, run])) !== true) {
        throw new Error("One of Pi's extensions consumed the prompt, so Pi started no run");
      }
    } catch (error) {
      await runtime.dispose();
      throw error;
    }
    const id = session.sessionId;
    const ended = finish(runtime, run).finally(() => this.running.delete(id));
    this.running.set(id, { session, ended });
    return { id };
  }
}

async function finish(runtime: AgentSessionRuntime, run: Promise<void>): Promise<void> {
  try {
    await run;
  } finally {
    await runtime.dispose();
  }
}

function openStoredSession(directory: string, id: string): SessionManager {
  const path = SessionManager.findById(directory, id);
  if (path === undefined) {
    throw new FailedOperation("notFound", `There is no session ${id}`);
  }
  return SessionManager.open(path);
}

function createRuntime(cwd: string): Promise<AgentSessionRuntime> {
  return createAgentSessionRuntime(createSession, {
    cwd,
    agentDir: getAgentDir(),
    sessionManager: SessionManager.create(cwd),
  });
}

const createSession: CreateAgentSessionRuntimeFactory = async ({
  cwd,
  agentDir,
  sessionManager,
}) => {
  const projectTrusted = new ProjectTrustStore(agentDir).get(cwd) ?? false;
  // Without `projectTrusted`, Pi's SDK trusts every folder and runs the extensions in it.
  const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted });
  const services = await createAgentSessionServices({ cwd, agentDir, settingsManager });
  const [failed] = services.resourceLoader.getExtensions().errors;
  if (failed !== undefined) {
    // Pi's CLI refuses to start too, because the extension can be one that blocks dangerous commands.
    throw new Error(`Failed to load extension "${failed.path}": ${failed.error}`);
  }
  const created = await createAgentSessionFromServices({ services, sessionManager });
  return { ...created, services, diagnostics: services.diagnostics };
};
