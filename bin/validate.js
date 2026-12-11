#!/usr/bin/env node
import { runValidation } from "../src/validate.js";

function formatReport(report) {
  const lines = [];
  lines.push(`gRPC pick-first failover validator: ${report.ok ? "PASS" : "FAIL"}`);
  lines.push(`virtual time: ${report.virtualTimeSeconds}s`);
  lines.push(
    `requests: primary ${report.totals.primarySucceeded}/${report.totals.primaryRequests} succeeded; `
    + `bystander ${report.totals.bystanderSucceeded}/${report.totals.bystanderRequests} succeeded`,
  );
  lines.push("");
  for (const check of report.checks) {
    lines.push(`${check.passed ? "PASS" : "FAIL"}  ${check.id} — ${check.detail}`);
  }
  lines.push("");
  for (const [name, summary] of Object.entries(report.clients)) {
    lines.push(
      `${name}: success=${summary.successRate}, attempts=${summary.attemptDispatches}, `
      + `retries=${summary.retryAttempts}, violations=${summary.policyViolations}, `
      + `staleRejected=${summary.staleUpdatesRejected}, maxSwitch=${summary.maxSwitchLatencySeconds}s`,
    );
    lines.push(`memory=${JSON.stringify(summary.memory.usage)}`);
  }
  return lines.join("\n");
}

const asJson = process.argv.includes("--json");
try {
  const report = await runValidation();
  if (asJson) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(`${formatReport(report)}\n`);
  }
  process.exitCode = report.ok ? 0 : 1;
} catch (error) {
  process.stderr.write(`${error.stack ?? error.message}\n`);
  process.exitCode = 1;
}
