import type { IFilesHandler } from "../src/connection/types.ts";

export function fakeFilesHandler(overrides: Partial<IFilesHandler> = {}): IFilesHandler {
  return {
    listDirectory: async () => ({ entries: [] }),
    readFile: async () => ({ content: "" }),
    writeFile: async () => null,
    deleteFile: async () => null,
    createDirectory: async () => null,
    deleteDirectory: async () => null,
    ...overrides,
  };
}
