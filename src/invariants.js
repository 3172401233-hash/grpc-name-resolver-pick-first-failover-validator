import { ACCEPTANCE, MEMORY_LIMIT_KEYS } from "./limits.js";

export function checkSingleActivePick(trace) {
  let openPickId = null;
  const violations = [];
  for (const event of trace) {
    if (event.type === "pick-selected") {
      if (openPickId !== null) {
        violations.push({
          at: event.at,
          existingPickId: openPickId,
          newPickId: event.pickId,
          reason: "second pick selected before previous revocation",
        });
      }
      openPickId = event.pickId;
    } else if (event.type === "pick-revoked") {
      if (openPickId !== event.pickId) {
        violations.push({
          at: event.at,
          expectedPickId: openPickId,
          revokedPickId: event.pickId,
          reason: "revocation does not match the open pick",
        });
      }
      openPickId = null;
    } else if (event.type === "pick-unavailable") {
      if (openPickId !== null) {
        violations.push({
          at: event.at,
          openPickId,
          reason: "pick unavailable while a pick is still open",
        });
      }
      openPickId = null;
    }
  }
  return { passed: violations.length === 0, violations };
}

export function checkDispatchGenerationFencing(trace) {
  let accepted = null;
  const violations = [];
  for (const event of trace) {
    if (event.type === "resolver-update-accepted") {
      accepted = event;
      continue;
    }
    if (event.type !== "attempt-dispatched") continue;
    if (!accepted) {
      violations.push({ requestId: event.requestId, reason: "dispatch before any accepted generation" });
      continue;
    }
    if (event.generation !== accepted.generation) {
      violations.push({
        requestId: event.requestId,
        actualGeneration: event.generation,
        activeGeneration: accepted.generation,
        reason: "attempt used a stale resolver generation",
      });
    }
    if (event.policyRevision !== accepted.policyRevision) {
      violations.push({
        requestId: event.requestId,
        actualPolicyRevision: event.policyRevision,
        activePolicyRevision: accepted.policyRevision,
        reason: "attempt used a stale LB policy revision",
      });
    }
    if (!accepted.endpointIds.includes(event.endpointId)) {
      violations.push({
        requestId: event.requestId,
        endpointId: event.endpointId,
        generation: accepted.generation,
        reason: "attempt selected an endpoint absent from the active complete snapshot",
      });
    }
  }
  return { passed: violations.length === 0, violations };
}

export function checkAcceptedGenerationsMonotonic(trace) {
  let previous = 0;
  const violations = [];
  for (const event of trace) {
    if (event.type !== "resolver-update-accepted") continue;
    if (event.generation <= previous) {
      violations.push({
        at: event.at,
        generation: event.generation,
        previousGeneration: previous,
        reason: "accepted resolver generations must be monotonic",
      });
    }
    previous = Math.max(previous, event.generation);
  }
  return { passed: violations.length === 0, violations };
}

export function checkMemoryBounds(memory) {
  const violations = [];
  for (const [usageKey, limitKey] of Object.entries(MEMORY_LIMIT_KEYS)) {
    const used = memory?.usage?.[usageKey] ?? 0;
    const cap = memory?.limits?.[limitKey];
    if (!Number.isInteger(cap) || cap <= 0 || used > cap) {
      violations.push({ usageKey, limitKey, used, cap });
    }
  }
  return { passed: violations.length === 0, violations };
}

export function runInvariantChecks(clients) {
  const checks = [];
  const add = (id, title, passed, detail, measurements = {}) => {
    checks.push({ id, title, passed: Boolean(passed), detail, ...measurements });
  };

  for (const entry of clients) {
    const { client, summary, expectedStaleRejections } = entry;
    const trace = client.trace.toArray();
    const prefix = client.name;

    add(
      `${prefix}-success-rate`,
      `${prefix}: normal RPC success rate`,
      summary.successRate >= ACCEPTANCE.minSuccessRate,
      `successRate=${summary.successRate}, threshold=${ACCEPTANCE.minSuccessRate}, completed=${summary.completedRequests}`,
      { actual: summary.successRate, limit: ACCEPTANCE.minSuccessRate },
    );
    add(
      `${prefix}-no-policy-violations`,
      `${prefix}: zero LB policy violations`,
      summary.policyViolations === ACCEPTANCE.maxPolicyViolations,
      `policyViolations=${summary.policyViolations}`,
      { actual: summary.policyViolations, limit: ACCEPTANCE.maxPolicyViolations },
    );
    add(
      `${prefix}-no-violating-retries`,
      `${prefix}: zero retries violating LB policy`,
      summary.policyViolatingRetries === ACCEPTANCE.maxPolicyViolations,
      `policyViolatingRetries=${summary.policyViolatingRetries}, retryAttempts=${summary.retryAttempts}`,
      { actual: summary.policyViolatingRetries, limit: ACCEPTANCE.maxPolicyViolations },
    );
    add(
      `${prefix}-switch-within-two-seconds`,
      `${prefix}: address switch within 2 seconds`,
      summary.maxSwitchLatencySeconds <= ACCEPTANCE.switchTimeoutSeconds,
      `maxSwitchLatencySeconds=${summary.maxSwitchLatencySeconds}`,
      { actual: summary.maxSwitchLatencySeconds, limit: ACCEPTANCE.switchTimeoutSeconds },
    );

    const picks = checkSingleActivePick(trace);
    add(
      `${prefix}-single-active-pick`,
      `${prefix}: at most one active pick`,
      picks.passed,
      picks.passed ? "pick/revocation events are strictly paired" : JSON.stringify(picks.violations),
      { violations: picks.violations },
    );

    const fencing = checkDispatchGenerationFencing(trace);
    add(
      `${prefix}-dispatch-generation-fencing`,
      `${prefix}: every attempt uses the active complete generation`,
      fencing.passed,
      fencing.passed ? "all dispatched tickets match the active snapshot and endpoint set" : JSON.stringify(fencing.violations),
      { violations: fencing.violations },
    );

    const monotonic = checkAcceptedGenerationsMonotonic(trace);
    add(
      `${prefix}-monotonic-resolver-generations`,
      `${prefix}: accepted resolver generations are monotonic`,
      monotonic.passed,
      monotonic.passed ? `accepted generations reached ${summary.generationSwitches} updates` : JSON.stringify(monotonic.violations),
      { violations: monotonic.violations },
    );

    const memory = checkMemoryBounds(summary.memory);
    add(
      `${prefix}-fixed-memory-bounds`,
      `${prefix}: resolver/subchannel/backoff/RPC/policy state stays capped`,
      memory.passed,
      memory.passed ? JSON.stringify(summary.memory.usage) : JSON.stringify(memory.violations),
      { usage: summary.memory.usage, violations: memory.violations },
    );

    add(
      `${prefix}-stale-pushes-fenced`,
      `${prefix}: stale resolver pushes are rejected`,
      summary.staleUpdatesRejected === expectedStaleRejections,
      `staleUpdatesRejected=${summary.staleUpdatesRejected}, expected=${expectedStaleRejections}`,
      { actual: summary.staleUpdatesRejected, expected: expectedStaleRejections },
    );
  }
  return checks;
}
