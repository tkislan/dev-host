import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { readConfig } from "./config.ts";

let directory: string;
let keyFile: string;
let required: NodeJS.ProcessEnv;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "dev-host-"));
  keyFile = join(directory, "api-key");
  writeFileSync(keyFile, "key-1");
  required = { MISSION_CONTROL_URL: "wss://app.example", MISSION_CONTROL_API_KEY_FILE: keyFile };
});

afterEach(() => rmSync(directory, { recursive: true }));

await test("needs only the app's address and the key", () => {
  assert.deepEqual(readConfig(required, "machine-1"), {
    missionControl: { url: new URL("wss://app.example"), apiKey: "key-1" },
    host: { name: "machine-1", logLevel: "info", promptWaitLimitMs: 50_000 },
    pi: { sessionDirectory: undefined },
  });
});

await test("takes the other settings from their variables", () => {
  const environment = {
    ...required,
    DEV_HOST_NAME: "build-box",
    DEV_HOST_LOG_LEVEL: "warn",
    PI_CODING_AGENT_SESSION_DIR: "/sessions",
  };

  const { host, pi } = readConfig(environment, "machine-1");

  assert.deepEqual(host, { name: "build-box", logLevel: "warn", promptWaitLimitMs: 50_000 });
  assert.deepEqual(pi, { sessionDirectory: "/sessions" });
});

await test("accepts an unencrypted address only for the same machine", () => {
  const unencrypted =
    "MISSION_CONTROL_URL must start with wss://, or with ws:// for localhost, 127.0.0.1 or [::1]";

  for (const url of ["ws://localhost:3000/", "ws://127.0.0.1:3000/", "ws://[::1]:3000/"]) {
    const environment = { ...required, MISSION_CONTROL_URL: url };
    assert.equal(readConfig(environment, "machine-1").missionControl.url.href, url);
  }
  for (const url of ["ws://app.example", "http://localhost", "app.example"]) {
    const environment = { ...required, MISSION_CONTROL_URL: url };
    assert.throws(() => readConfig(environment, "machine-1"), { message: unencrypted }, url);
  }
});

await test("refuses an address that has more than a host and a port", () => {
  const notOnlyHost = "MISSION_CONTROL_URL must have no user name, path, query or fragment";

  for (const url of ["wss://app.example/mission-control/", "wss://me@app.example"]) {
    const environment = { ...required, MISSION_CONTROL_URL: url };
    assert.throws(() => readConfig(environment, "machine-1"), { message: notOnlyHost }, url);
  }
});

await test("refuses a name that the app would refuse, also when it is the machine's hostname", () => {
  const message =
    "DEV_HOST_NAME must have only a-z, 0-9, - and _, and must be set when the machine's hostname has other characters";

  for (const name of ["Build-box", "build box", "build/box", "build.box", "böx", "build-box\n"]) {
    const environment = { ...required, DEV_HOST_NAME: name };
    assert.throws(() => readConfig(environment, "machine-1"), { message }, JSON.stringify(name));
  }
  assert.throws(() => readConfig(required, "Machine-1.local"), { message });

  const environment = { ...required, DEV_HOST_NAME: "build_box-2" };
  assert.equal(readConfig(environment, "Machine-1.local").host.name, "build_box-2");
});

await test("removes whitespace around the key", () => {
  writeFileSync(keyFile, " \r\nkey-1 \n\n");

  assert.equal(readConfig(required, "machine-1").missionControl.apiKey, "key-1");
});

await test("refuses a key file that is empty or holds more than a key, without quoting it", () => {
  const message =
    "MISSION_CONTROL_API_KEY_FILE must name a file that holds only the key, in printable ASCII without spaces";

  for (const contents of ["\n", "key 1", "first-half\nsecond-half", "“key-1”"]) {
    writeFileSync(keyFile, contents);
    assert.throws(() => readConfig(required, "machine-1"), { message }, JSON.stringify(contents));
  }
});

await test("doesn't quote a key that was set in place of the file's path", () => {
  const environment = { ...required, MISSION_CONTROL_API_KEY_FILE: "key-1" };

  assert.throws(() => readConfig(environment, "machine-1"), {
    message: "MISSION_CONTROL_API_KEY_FILE names a file that can't be read: ENOENT",
  });
});
