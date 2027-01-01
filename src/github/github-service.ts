import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Type, type Static } from "typebox";
import { Compile } from "typebox/compile";
import type { IHostService, ILogger } from "../common/types.ts";
import type { IGitHubHandler } from "../connection/types.ts";
import { CLEARED_GIT_VARIABLES } from "../git/git-service.ts";
import type { PullRequest } from "../protocol/host-response.schema.d.ts";
import type { GitDirectoryParams } from "../protocol/server-request.schema.d.ts";

const TIMEOUT_MS = 30_000;

const STATES = { OPEN: "open", MERGED: "merged", CLOSED: "closed" } as const;
const REVIEWS = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changesRequested",
  REVIEW_REQUIRED: "required",
  "": null,
} as const;

const outputSchema = Type.Object({
  number: Type.Integer(),
  url: Type.String(),
  state: Type.Enum(["OPEN", "MERGED", "CLOSED"]),
  isDraft: Type.Boolean(),
  additions: Type.Integer(),
  deletions: Type.Integer(),
  changedFiles: Type.Integer(),
  reviewDecision: Type.Enum(["APPROVED", "CHANGES_REQUESTED", "REVIEW_REQUIRED", ""]),
});
const outputValidator = Compile(outputSchema);

// Names no branch, because `gh pr view <branch>` doesn't find a pull request that comes from a fork.
const VIEW = ["pr", "view", "--json", Object.keys(outputSchema.properties).join(",")];

const execFileAsync = promisify(execFile);

export class GitHubService implements IGitHubHandler, IHostService {
  private readonly logger: ILogger;
  private readonly stop = new AbortController();

  constructor(logger: ILogger) {
    this.logger = logger;
  }

  activate(): void {}

  /** Stops the running lookups, which then finish with null. */
  dispose(): void {
    this.stop.abort();
  }

  /**
   * Finds the pull request of the checkout's current branch by the branch's name: an open one, or else the newest
   * merged or closed one, which can be from an earlier branch with that name. Returns null when `gh` can't give one,
   * whatever the reason, and logs that reason at `debug`.
   */
  async readPullRequest({ directory }: GitDirectoryParams): Promise<PullRequest | null> {
    try {
      const { state, isDraft, reviewDecision, ...rest } = parseOutput(
        await view(directory, this.stop.signal),
      );
      return {
        ...rest,
        state: state === "OPEN" && isDraft ? "draft" : STATES[state],
        review: REVIEWS[reviewDecision],
      };
    } catch (error) {
      this.logger.debug("Could not read the pull request", { directory, error });
      return null;
    }
  }
}

async function view(directory: string, signal: AbortSignal): Promise<string> {
  try {
    const { stdout } = await execFileAsync("gh", VIEW, {
      cwd: directory,
      env: {
        ...process.env,
        ...CLEARED_GIT_VARIABLES,
        // `GH_REPO` leads `gh` to another repository, and the other two put color codes into the JSON.
        GH_REPO: undefined,
        CLICOLOR_FORCE: undefined,
        GH_FORCE_TTY: undefined,
      },
      timeout: TIMEOUT_MS,
      signal,
    });
    return stdout;
  } catch (error) {
    if (error instanceof Error && "killed" in error && error.killed === true) {
      throw new Error(`gh didn't finish within ${TIMEOUT_MS / 1000} seconds`, { cause: error });
    }
    throw error;
  }
}

function parseOutput(text: string): Static<typeof outputSchema> {
  const output: unknown = JSON.parse(text);
  if (outputValidator.Check(output)) {
    return output;
  }
  const mismatches = outputValidator
    .Errors(output)
    .map(({ instancePath, message }) => `${instancePath} ${message}`);
  throw new Error(`gh's output doesn't match the schema: ${mismatches.join(", ")}`);
}
