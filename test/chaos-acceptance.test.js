import test from "node:test";
import assert from "node:assert/strict";
import { runValidation } from "../src/validate.js";

test("deterministic chaos scenario satisfies every acceptance threshold", async () => {
  const report = await runValidation();
  const failedChecks = report.checks.filter((check) => !check.passed);
  assert.deepEqual(failedChecks, [], JSON.stringify(failedChecks, null, 2));
  assert.equal(report.ok, true);

  const primaryRate = report.totals.primarySucceeded / report.totals.primaryRequests;
  const bystanderRate = report.totals.bystanderSucceeded / report.totals.bystanderRequests;
  assert.ok(primaryRate >= 0.999, `primary success rate ${primaryRate}`);
  assert.equal(primaryRate, 1);
  assert.equal(bystanderRate, 1);

  assert.equal(report.clients.primary.policyViolations, 0);
  assert.equal(report.clients.primary.policyViolatingRetries, 0);
  assert.equal(report.clients.primary.staleUpdatesRejected, 2);
  assert.ok(report.clients.primary.maxSwitchLatencySeconds <= 2);
  assert.equal(report.clients.bystander.policyViolations, 0);
  assert.equal(report.clients.bystander.successRate, 1);

  for (const check of report.checks) {
    if (check.id.endsWith("-fixed-memory-bounds")) assert.equal(check.passed, true);
  }
});
