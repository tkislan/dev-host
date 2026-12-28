import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { readConfig } from "./config.ts";

let directory: string;
let keyFile: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "dev-host-"));
  keyFile = join(directory, "api-key");
  writeFileSync(keyFile, "key-1");
  process.env.MISSION_CONTROL_URL = "wss://app.example";
  process.env.MISSION_CONTROL_API_KEY_FILE = keyFile;
  delete process.env.DEV_HOST_NAME;
  delete process.env.DEV_HOST_LOG_LEVEL;
  delete process.env.PI_CODING_AGENT_SESSION_DIR;
});

afterEach(() => rmSync(directory, { recursive: true }));

await test("needs only the app's address and the key", () => {
  assert.deepEqual(readConfig(), {
    missionControl: { url: new URL("wss://app.example"), apiKey: "key-1" },
    host: { name: hostname(), logLevel: "info" },
    pi: { sessionDirectory: undefined },
  });
});

await test("takes the other settings from their variables", () => {
  process.env.DEV_HOST_NAME = "build-box";
  process.env.DEV_HOST_LOG_LEVEL = "warn";
  process.env.PI_CODING_AGENT_SESSION_DIR = "/sessions";

  const { host, pi } = readConfig();

  assert.deepEqual(host, { name: "build-box", logLevel: "warn" });
  assert.deepEqual(pi, { sessionDirectory: "/sessions" });
});

await test("accepts an unencrypted address only for the same machine", () => {
  const unencrypted =
    "MISSION_CONTROL_URL must start with wss://, or with ws:// for localhost, 127.0.0.1 or [::1]";

  for (const url of ["ws://localhost:3000/", "ws://127.0.0.1:3000/", "ws://[::1]:3000/"]) {
    process.env.MISSION_CONTROL_URL = url;
    assert.equal(readConfig().missionControl.url.href, url);
  }
  for (const url of ["ws://app.example", "http://localhost", "app.example"]) {
    process.env.MISSION_CONTROL_URL = url;
    assert.throws(() => readConfig(), { message: unencrypted }, url);
  }
});

await test("refuses an address that has more than a host and a port", () => {
  const notOnlyHost = "MISSION_CONTROL_URL must have no user name, path, query or fragment";

  for (const url of ["wss://app.example/mission-control/", "wss://me@app.example"]) {
    process.env.MISSION_CONTROL_URL = url;
    assert.throws(() => readConfig(), { message: notOnlyHost }, url);
  }
});

await test("removes whitespace around the key", () => {
  writeFileSync(keyFile, " \r\nkey-1 \n\n");

  assert.equal(readConfig().missionControl.apiKey, "key-1");
});

await test("refuses a key file that is empty or holds more than a key, without quoting it", () => {
  const message =
    "MISSION_CONTROL_API_KEY_FILE must name a file that holds only the key, in printable ASCII without spaces";

  for (const contents of ["\n", "key 1", "first-half\nsecond-half", "“key-1”"]) {
    writeFileSync(keyFile, contents);
    assert.throws(() => readConfig(), { message }, JSON.stringify(contents));
  }
});

await test("doesn't quote a key that was set in place of the file's path", () => {
  process.env.MISSION_CONTROL_API_KEY_FILE = "key-1";

  assert.throws(() => readConfig(), {
    message: "MISSION_CONTROL_API_KEY_FILE names a file that can't be read: ENOENT",
  });
});
