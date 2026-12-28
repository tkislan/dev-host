import type { IGitHandler } from "./types.ts";

export function fakeGitHandler(): IGitHandler {
  return {
    listChanges: async () => ({ root: "/checkout/", staged: [], unstaged: [], conflicted: [] }),
    listBranches: async () => ({ local: [], remote: [] }),
    stage: async () => null,
    unstage: async () => null,
    reject: async () => null,
    commit: async () => null,
    pull: async () => null,
    push: async () => null,
    sync: async () => null,
    checkout: async () => ({ outcome: "switched" }),
    listStash: async () => ({ entries: [] }),
    dropStash: async () => null,
    restoreStash: async () => null,
  };
}
