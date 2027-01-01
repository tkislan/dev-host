import type { IGitHubHandler } from "./types.ts";

export function fakeGitHubHandler(): IGitHubHandler {
  return { readPullRequest: async () => null };
}
