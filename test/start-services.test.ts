import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";

for (const step of ["create", "activate"]) {
  await test(`ends the host with exit code 1 when it can't ${step} a service, though the caller catches errors`, () => {
    const { status, stdout } = spawnSync(
      process.execPath,
      [join(import.meta.dirname, "start-failing-service.ts"), step],
      { encoding: "utf8", timeout: 5_000 },
    );

    assert.match(
      stdout,
      /^\{.+"level":"error","message":"A service failed to start".+The service is broken.+\}\n$/,
    );
    assert.equal(status, 1);
  });
}
