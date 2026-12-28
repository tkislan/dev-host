import {
  createAgentSessionFromServices,
  createAgentSessionRuntime,
  createAgentSessionServices,
  getAgentDir,
  ProjectTrustStore,
  SessionManager,
  SettingsManager,
  type AgentSessionRuntime,
  type CreateAgentSessionRuntimeFactory,
  type SessionEntry,
} from "@earendil-works/pi-coding-agent";
import type { IConfig } from "../config/config.ts";
import type { ISession, ISessionOptions, SessionState } from "./types.ts";

export class PiSession implements ISession {
  readonly id: string;
  readonly prompt: string;
  readonly startedAt = new Date();
  state: SessionState = "starting";
  private readonly directory: string;
  private readonly onEnded: (session: ISession) => void;
  private readonly manager: SessionManager;
  private readonly stopRequested = Promise.withResolvers<void>();
  private ended: Promise<void> | undefined;

  constructor({ directory, prompt, onEnded }: ISessionOptions, config: IConfig) {
    this.directory = directory;
    this.prompt = prompt;
    this.onEnded = onEnded;
    this.manager = SessionManager.create(directory, config.pi.sessionDirectory);
    this.id = this.manager.getSessionId();
  }

  start(): Promise<void> {
    const accepted = Promise.withResolvers<void>();
    // Nobody handles an error after Pi has accepted the prompt, so it ends the host.
    this.ended = this.live(accepted);
    return accepted.promise;
  }

  async stop(): Promise<void> {
    this.stopRequested.resolve();
    await this.ended;
  }

  entries(): SessionEntry[] {
    return this.manager.getBranch();
  }

  private async live(accepted: PromiseWithResolvers<void>): Promise<void> {
    let runtime: AgentSessionRuntime | undefined;
    let run: Promise<void>;
    try {
      runtime = await createRuntime(this.directory, this.manager);
      await runtime.session.bindExtensions({});
      const started = Promise.withResolvers<boolean>();
      run = runtime.session.prompt(this.prompt, {
        expandPromptTemplates: false,
        preflightResult: (disposition) => started.resolve(disposition === "started"),
      });
      if ((await Promise.race([started.promise, run])) !== true) {
        throw new Error("One of Pi's extensions consumed the prompt, so Pi started no run");
      }
    } catch (error) {
      await this.end(runtime);
      accepted.reject(error);
      return;
    }
    this.state = "running";
    accepted.resolve();
    try {
      // A stop waits until here: before Pi has accepted the prompt, `abort()` may have no effect.
      await Promise.race([run, this.stopRequested.promise]);
      await runtime.session.abort();
      await run;
    } finally {
      await this.end(runtime);
    }
  }

  private async end(runtime: AgentSessionRuntime | undefined): Promise<void> {
    await runtime?.dispose();
    this.state = "ended";
    this.onEnded(this);
  }
}

function createRuntime(cwd: string, sessionManager: SessionManager): Promise<AgentSessionRuntime> {
  return createAgentSessionRuntime(createSession, { cwd, agentDir: getAgentDir(), sessionManager });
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
  const refused = services.diagnostics.find(({ type }) => type === "error");
  if (refused !== undefined) {
    throw new Error(refused.message);
  }
  const created = await createAgentSessionFromServices({ services, sessionManager });
  return { ...created, services, diagnostics: services.diagnostics };
};
