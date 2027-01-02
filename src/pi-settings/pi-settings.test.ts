import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { PiSettings } from "./pi-settings.ts";

let root: string;
let folder: string;
let agentDirectory: string;
let file: string;
let settings: PiSettings;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "dev-host-settings-"));
  folder = join(root, "folder");
  agentDirectory = join(root, "agent");
  file = join(agentDirectory, "settings.json");
  settings = new PiSettings(agentDirectory);
});

afterEach(() => rmSync(root, { recursive: true }));

await test("puts the profile over the machine's settings, and leaves the file as it is", async () => {
  const stored = { followUpMode: "all", compaction: { enabled: true, reserveTokens: 5_000 } };
  writeSettings(agentDirectory, stored);
  settings.setProfile({ cacheWarming: "off", compaction: { enabled: false } });

  const manager = settings.createManager(folder, false);
  await manager.reload();

  assert.deepEqual(manager.getSettings(), {
    followUpMode: "all",
    cacheWarming: "off",
    compaction: { enabled: false, reserveTokens: 5_000 },
  });
  assert.equal(manager.getCacheWarmingMode(), "off");
  manager.setFollowUpMode("one-at-a-time");
  await manager.flush();
  assert.deepEqual(readStored(), stored);
});

await test("goes back to the machine's setting when the profile no longer has it", () => {
  writeSettings(agentDirectory, { followUpMode: "all" });
  settings.setProfile({ followUpMode: "one-at-a-time" });

  settings.setProfile({});

  assert.equal(settings.createManager(folder, false).getFollowUpMode(), "all");
});

await test("keeps a tool turned off on the machine when the profile only adds another one", () => {
  writeSettings(agentDirectory, { defaultTools: ["-bash"] });
  settings.setProfile({ defaultTools: ["+grep"] });

  const tools = settings.createManager(folder, false).getDefaultTools();

  assert.deepEqual(tools, ["read", "edit", "write", "grep"]);
});

await test("puts a folder's settings over the profile only when the folder is trusted", () => {
  writeSettings(join(folder, ".pi"), { followUpMode: "one-at-a-time" });
  settings.setProfile({ followUpMode: "all", cacheWarming: "off" });

  assert.deepEqual(settings.createManager(folder, true).getSettings(), {
    followUpMode: "one-at-a-time",
    cacheWarming: "off",
  });
  assert.deepEqual(settings.createManager(folder, false).getSettings(), {
    followUpMode: "all",
    cacheWarming: "off",
  });
});

await test("refuses a folder's settings that it can't read only when the folder is trusted", () => {
  mkdirSync(join(folder, ".pi"), { recursive: true });

  for (const content of ["{", ""]) {
    writeFileSync(join(folder, ".pi", "settings.json"), content);

    const label = JSON.stringify(content);
    assert.throws(() => settings.createManager(folder, true), /\.pi\/settings\.json/, label);
    assert.deepEqual(settings.createManager(folder, false).getSettings(), {}, label);
  }
});

await test("doesn't take an empty file for a machine without settings", () => {
  mkdirSync(agentDirectory);
  writeFileSync(file, "");

  assert.throws(() => settings.createManager(folder, false), /agent\/settings\.json/);
});

await test("changes, adds and removes settings in the machine's file, and writes nothing else to it", () => {
  writeSettings(agentDirectory, {
    madeUp: 1,
    followUpMode: "all",
    compaction: { enabled: false, reserveTokens: 5_000 },
  });
  settings.setProfile({ cacheWarming: "off" });

  settings.changeMachineSettings({
    followUpMode: null,
    compaction: { enabled: null, keepRecentTokens: 9_000 },
    defaultTools: ["+grep"],
  });

  const changed = {
    madeUp: 1,
    compaction: { reserveTokens: 5_000, keepRecentTokens: 9_000 },
    defaultTools: ["+grep"],
  };
  assert.deepEqual(readStored(), changed);
  assert.deepEqual(settings.readMachineSettings(), changed);
});

await test("removes settings by the names it reads, also when the file has Pi's old names for them", () => {
  writeSettings(agentDirectory, { queueMode: "all", websockets: true });
  assert.deepEqual(settings.readMachineSettings(), { steeringMode: "all", transport: "websocket" });

  settings.changeMachineSettings({ steeringMode: null, transport: null });

  assert.deepEqual(readStored(), {});
});

await test("creates the machine's file when Pi was never used there", () => {
  assert.deepEqual(settings.readMachineSettings(), {});

  settings.changeMachineSettings({ followUpMode: "all" });

  assert.deepEqual(readStored(), { followUpMode: "all" });
});

await test("refuses a change with an invalid value, and keeps the file as it was", () => {
  const stored = { followUpMode: "all" };
  writeSettings(agentDirectory, stored);

  assert.throws(
    () =>
      settings.changeMachineSettings({
        followUpMode: "one-at-a-time",
        compaction: { reserveTokens: -1 },
      }),
    /\/compaction\/reserveTokens/,
  );

  assert.deepEqual(readStored(), stored);
});

await test("refuses a profile with an invalid value, and keeps the previous one", () => {
  settings.setProfile({ followUpMode: "all" });

  assert.throws(
    () => settings.setProfile({ followUpMode: "one-at-a-time", compaction: { reserveTokens: -1 } }),
    /\/compaction\/reserveTokens/,
  );

  assert.equal(settings.createManager(folder, false).getFollowUpMode(), "all");
});

await test("doesn't follow a change to the object that the profile was set from", () => {
  const compaction = { reserveTokens: 5_000 };
  settings.setProfile({ compaction });

  compaction.reserveTokens = -1;

  const used = settings.createManager(folder, false).getSettings();
  assert.deepEqual(used, { compaction: { reserveTokens: 5_000 } });
});

await test("doesn't replace a file that it can't read, or quote it in the error", () => {
  const broken = '{ "httpProxy": user:password@proxy }';
  mkdirSync(agentDirectory);
  writeFileSync(file, broken);

  assert.throws(() => settings.changeMachineSettings({ followUpMode: "all" }), {
    message: `Pi can't read ${file}: it isn't a JSON object`,
  });

  assert.equal(readFileSync(file, "utf8"), broken);
});

await test("says why a file can't be opened", () => {
  mkdirSync(file, { recursive: true });

  assert.throws(() => settings.readMachineSettings(), /agent\/settings\.json: EISDIR/);
});

function writeSettings(directory: string, values: object): void {
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "settings.json"), JSON.stringify(values));
}

function readStored(): unknown {
  return JSON.parse(readFileSync(file, "utf8"));
}
