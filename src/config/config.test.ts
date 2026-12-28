import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { readConfig } from "./config.ts";

let directory: string;
let keyFile: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "dev-host-"));
  keyFile = join(directory, "api-key");
});

afterEach(() => rmSync(directory, { recursive: true }));

await test("uses the hostname only without a name, and accepts wss:// and a local ws://", () => {
  writeFileSync(keyFile, "key-1");
  const local = {
    MISSION_CONTROL_URL: "ws://localhost:3000",
    MISSION_CONTROL_API_KEY_FILE: keyFile,
  };
  const named = { ...local, DEV_HOST_NAME: "build-box" };
  const blankName = { ...local, DEV_HOST_NAME: "" };
  const localIpv6 = { ...local, MISSION_CONTROL_URL: "ws://[::1]:3000" };
  const remote = { ...local, MISSION_CONTROL_URL: "wss://app.example" };

  assert.equal(readConfig(local, "machine-1").host.name, "machine-1");
  assert.equal(readConfig(named, "machine-1").host.name, "build-box");
  assert.throws(() => readConfig(blankName, "machine-1"), /DEV_HOST_NAME/);

  assert.equal(readConfig(local, "machine-1").missionControl.url.href, "ws://localhost:3000/");
  assert.equal(readConfig(localIpv6, "machine-1").missionControl.url.href, "ws://[::1]:3000/");
  assert.equal(readConfig(remote, "machine-1").missionControl.url.href, "wss://app.example/");
});

await test("refuses an address that would send the key unencrypted, or that has more than a host and a port", () => {
  writeFileSync(keyFile, "key-1");
  const unencrypted =
    "MISSION_CONTROL_URL must start with wss://, or with ws:// for localhost, 127.0.0.1 or [::1]";
  const notOnlyHost = "MISSION_CONTROL_URL must have no user name, path, query or fragment";
  const cases = [
    { url: "app.example", message: "MISSION_CONTROL_URL must be a URL" },
    { url: "ws://app.example", message: unencrypted },
    { url: "http://app.example", message: unencrypted },
    { url: "wss://app.example/mission-control/", message: notOnlyHost },
    { url: "wss://me@app.example", message: notOnlyHost },
  ];

  for (const { url, message } of cases) {
    const environment = { MISSION_CONTROL_URL: url, MISSION_CONTROL_API_KEY_FILE: keyFile };
    assert.throws(() => readConfig(environment, "machine-1"), { message });
  }
});

await test("takes the folder of Pi's sessions from Pi's variable, and refuses a blank one", () => {
  writeFileSync(keyFile, "key-1");
  const unset = {
    MISSION_CONTROL_URL: "wss://app.example",
    MISSION_CONTROL_API_KEY_FILE: keyFile,
  };
  const set = { ...unset, PI_CODING_AGENT_SESSION_DIR: "/sessions" };
  const blank = { ...unset, PI_CODING_AGENT_SESSION_DIR: "" };

  assert.equal(readConfig(unset, "machine-1").pi.sessionDirectory, undefined);
  assert.equal(readConfig(set, "machine-1").pi.sessionDirectory, "/sessions");
  assert.throws(() => readConfig(blank, "machine-1"), {
    message: "PI_CODING_AGENT_SESSION_DIR must not be blank",
  });
});

await test("logs from the level info unless another one is set, and refuses an unknown one", () => {
  writeFileSync(keyFile, "key-1");
  const unset = {
    MISSION_CONTROL_URL: "wss://app.example",
    MISSION_CONTROL_API_KEY_FILE: keyFile,
  };

  assert.equal(readConfig(unset, "machine-1").host.logLevel, "info");
  assert.equal(
    readConfig({ ...unset, DEV_HOST_LOG_LEVEL: "warn" }, "machine-1").host.logLevel,
    "warn",
  );
  for (const level of ["verbose", ""]) {
    assert.throws(() => readConfig({ ...unset, DEV_HOST_LOG_LEVEL: level }, "machine-1"), {
      message: "DEV_HOST_LOG_LEVEL must be one of debug, info, warn, error",
    });
  }
});

await test("removes whitespace around the key, and never quotes a key it refuses, even as the file's path", () => {
  const environment = {
    MISSION_CONTROL_URL: "wss://app.example",
    MISSION_CONTROL_API_KEY_FILE: keyFile,
  };

  writeFileSync(keyFile, " \r\nkey-1 \n\n");
  assert.equal(readConfig(environment, "machine-1").missionControl.apiKey, "key-1");

  writeFileSync(keyFile, "first-half\nsecond-half");
  for (const path of [keyFile, "first-half"]) {
    assert.throws(
      () => readConfig({ ...environment, MISSION_CONTROL_API_KEY_FILE: path }, "machine-1"),
      (error: Error) => {
        assert.match(error.message, /MISSION_CONTROL_API_KEY_FILE/);
        assert.doesNotMatch(error.message, /first-half|second-half/);
        return true;
      },
    );
  }
});

await test("refuses a key file that is empty or holds more than a key", () => {
  const environment = {
    MISSION_CONTROL_URL: "wss://app.example",
    MISSION_CONTROL_API_KEY_FILE: keyFile,
  };

  for (const contents of ["\n", "key 1"]) {
    writeFileSync(keyFile, contents);
    assert.throws(() => readConfig(environment, "machine-1"), {
      message:
        "MISSION_CONTROL_API_KEY_FILE must name a file that holds only the key, in printable ASCII without spaces",
    });
  }
});
