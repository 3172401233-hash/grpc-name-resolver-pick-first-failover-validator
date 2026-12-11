import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const cliPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "bin", "validate.js");

test("validator CLI exits zero and emits passing JSON", () => {
  const result = spawnSync(process.execPath, [cliPath, "--json"], {
    encoding: "utf8",
    timeout: 30000,
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const report = JSON.parse(result.stdout);
  assert.equal(report.ok, true);
  assert.ok(report.checks.length >= 16);
});
