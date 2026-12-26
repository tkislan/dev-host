import type { ISessionsHandler } from "../src/connection/types.ts";

export function fakeSessionsHandler(): ISessionsHandler {
  return {
    startSession: async () => ({ id: "session-1" }),
    listSessions: async () => ({ sessions: [] }),
    readSession: async () => ({ running: false, entries: [] }),
  };
}
