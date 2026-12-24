import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { readSettings } from "../src/settings.ts";

let directory: string;
let keyFile: string;

before(() => {
  directory = mkdtempSync(join(tmpdir(), "dev-host-"));
  keyFile = join(directory, "api-key");
});

after(() => rmSync(directory, { recursive: true }));

await test("uses the hostname only without a name, and ws:// only for this machine", () => {
  writeFileSync(keyFile, "key-1");
  const local = {
    MISSION_CONTROL_URL: "ws://localhost:3000",
    MISSION_CONTROL_API_KEY_FILE: keyFile,
  };
  const named = { ...local, DEV_HOST_NAME: "build-box" };
  const blankName = { ...local, DEV_HOST_NAME: " " };
  const remote = { ...local, MISSION_CONTROL_URL: "wss://app.example" };
  const remoteWithoutTls = { ...local, MISSION_CONTROL_URL: "ws://app.example" };
  const withPath = { ...local, MISSION_CONTROL_URL: "wss://app.example/mission-control/" };

  assert.equal(readSettings(local, "machine-1").name, "machine-1");
  assert.equal(readSettings(named, "machine-1").name, "build-box");
  assert.throws(() => readSettings(blankName, "machine-1"), /DEV_HOST_NAME/);

  assert.equal(readSettings(local, "machine-1").url.href, "ws://localhost:3000/");
  assert.equal(readSettings(remote, "machine-1").url.href, "wss://app.example/");
  assert.throws(() => readSettings(remoteWithoutTls, "machine-1"), /MISSION_CONTROL_URL/);
  assert.throws(() => readSettings(withPath, "machine-1"), /MISSION_CONTROL_URL/);
});

await test("removes whitespace around the key, and never quotes a key it refuses, even as the file's path", () => {
  const environment = {
    MISSION_CONTROL_URL: "wss://app.example",
    MISSION_CONTROL_API_KEY_FILE: keyFile,
  };

  writeFileSync(keyFile, " \r\nkey-1 \n\n");
  assert.equal(readSettings(environment, "machine-1").apiKey, "key-1");

  writeFileSync(keyFile, "first-half\nsecond-half");
  for (const path of [keyFile, "first-half"]) {
    assert.throws(
      () => readSettings({ ...environment, MISSION_CONTROL_API_KEY_FILE: path }, "machine-1"),
      (error: Error) => {
        assert.match(error.message, /MISSION_CONTROL_API_KEY_FILE/);
        assert.doesNotMatch(error.message, /first-half|second-half/);
        return true;
      },
    );
  }
});

await test("ends the host with exit code 1, and logs the invalid setting to stdout", () => {
  const { status, stdout } = spawnSync(
    process.execPath,
    [join(import.meta.dirname, "../src/main.ts")],
    { env: {}, encoding: "utf8" },
  );

  assert.match(stdout, /MISSION_CONTROL_URL must be set/);
  assert.equal(status, 1);
});
