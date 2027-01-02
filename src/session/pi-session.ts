import {
  createAgentSessionFromServices,
  createAgentSessionRuntime,
  createAgentSessionServices,
  getAgentDir,
  ProjectTrustStore,
  SessionManager,
  type AgentSession,
  type AgentSessionRuntime,
  type CreateAgentSessionRuntimeFactory,
  type SessionEntry,
} from "@earendil-works/pi-coding-agent";
import { once } from "node:events";
import { access, constants } from "node:fs/promises";
import type { IConfig } from "../config/config.ts";
import type { IPiSettings } from "../pi-settings/types.ts";
import type { ISession, ISessionOptions, SessionState } from "./types.ts";

export class PiSession implements ISession {
  readonly id: string;
  readonly prompt: string;
  readonly startedAt = new Date();
  state: SessionState = "starting";
  private readonly directory: string;
  private readonly storedPath: string | undefined;
  private readonly onEnded: (session: ISession) => void;
  private readonly settings: IPiSettings;
  private readonly manager: SessionManager;
  private readonly accepted = Promise.withResolvers<void>();
  private readonly stopRequested = Promise.withResolvers<void>();
  private readonly disposed = Promise.withResolvers<void>();
  private agentSession: AgentSession | undefined;
  private ended: Promise<void> | undefined;

  constructor(
    { directory, prompt, storedPath, onEnded }: ISessionOptions,
    config: IConfig,
    settings: IPiSettings,
  ) {
    this.directory = directory;
    this.prompt = prompt;
    this.storedPath = storedPath;
    this.onEnded = onEnded;
    this.settings = settings;
    this.manager =
      storedPath === undefined
        ? SessionManager.create(directory, config.pi.sessionDirectory)
        : SessionManager.open(storedPath, config.pi.sessionDirectory, directory);
    this.id = this.manager.getSessionId();
  }

  start(): Promise<void> {
    // Nobody handles an error after Pi has accepted the prompt, so it ends the host.
    this.ended = this.runToEnd();
    return this.accepted.promise;
  }

  async send(prompt: string, timeout: AbortSignal): Promise<boolean> {
    const timedOut = once(timeout, "abort");
    await Promise.race([Promise.allSettled([this.accepted.promise]), timedOut]);
    if (this.agentSession?.isStreaming) {
      await sendToPi(this.agentSession, prompt);
      return true;
    }
    // Waiting for `ended` would handle the error of a failed run, which has to end the host.
    await Promise.race([this.disposed.promise, timedOut]);
    return false;
  }

  async stop(): Promise<void> {
    this.stopRequested.resolve();
    await this.ended;
  }

  entries(): SessionEntry[] {
    return this.manager.getBranch();
  }

  queued(): string[] {
    return [...(this.agentSession?.getFollowUpMessages() ?? [])];
  }

  private async runToEnd(): Promise<void> {
    let runtime: AgentSessionRuntime | undefined;
    let run: Promise<void>;
    try {
      if (this.storedPath !== undefined) {
        // Pi writes to it only after it has accepted the prompt, when a failure ends the host.
        await access(this.storedPath, constants.W_OK);
      }
      runtime = await createRuntime(this.directory, this.manager, this.settings);
      await runtime.session.bindExtensions({});
      ({ run } = await sendToPi(runtime.session, this.prompt));
    } catch (error) {
      await this.end(runtime);
      this.accepted.reject(error);
      return;
    }
    const { session } = runtime;
    this.agentSession = session;
    this.state = "running";
    this.accepted.resolve();
    try {
      // `run` finishes early when the prompt was queued into a run that an extension started.
      const finished = run.then(() => session.waitForIdle());
      // A stop waits until here: before Pi has accepted the prompt, `abort()` may have no effect.
      await Promise.race([finished, this.stopRequested.promise]);
      await session.abort();
      await run;
    } finally {
      await this.end(runtime);
    }
  }

  private async end(runtime: AgentSessionRuntime | undefined): Promise<void> {
    await runtime?.dispose();
    this.state = "ended";
    this.onEnded(this);
    this.disposed.resolve();
  }
}

async function sendToPi(session: AgentSession, prompt: string): Promise<{ run: Promise<void> }> {
  const taken = Promise.withResolvers<boolean>();
  const run = session.prompt(prompt, {
    expandPromptTemplates: false,
    streamingBehavior: "followUp",
    preflightResult: (disposition) => taken.resolve(disposition !== "handled"),
  });
  if ((await Promise.race([taken.promise, run])) !== true) {
    throw new Error("One of Pi's extensions consumed the prompt");
  }
  return { run };
}

function createRuntime(
  cwd: string,
  sessionManager: SessionManager,
  settings: IPiSettings,
): Promise<AgentSessionRuntime> {
  return createAgentSessionRuntime((options) => createSession(options, settings), {
    cwd,
    agentDir: getAgentDir(),
    sessionManager,
  });
}

async function createSession(
  { cwd, agentDir, sessionManager }: Parameters<CreateAgentSessionRuntimeFactory>[0],
  settings: IPiSettings,
): ReturnType<CreateAgentSessionRuntimeFactory> {
  const projectTrusted = new ProjectTrustStore(agentDir).get(cwd) ?? false;
  const settingsManager = settings.createManager(cwd, projectTrusted);
  const services = await createAgentSessionServices({ cwd, agentDir, settingsManager });
  const [failed] = services.resourceLoader.getExtensions().errors;
  if (failed !== undefined) {
    // Pi's CLI refuses to start too, because the extension can be one that blocks dangerous commands.
    throw new Error(`Failed to load extension "${failed.path}": ${failed.error}`);
  }
  const refused = services.diagnostics.find(({ type }) => type === "error");
  if (refused !== undefined) {
    throw new Error(refused.message);
  }
  const created = await createAgentSessionFromServices({ services, sessionManager });
  return { ...created, services, diagnostics: services.diagnostics };
}
