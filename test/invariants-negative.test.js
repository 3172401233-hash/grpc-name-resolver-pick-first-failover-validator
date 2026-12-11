import test from "node:test";
import assert from "node:assert/strict";
import {
  checkSingleActivePick,
  checkDispatchGenerationFencing,
  checkMemoryBounds,
} from "../src/invariants.js";

test("single-pick checker rejects overlapping active picks", () => {
  const result = checkSingleActivePick([
    { type: "pick-selected", pickId: "pick-1", at: 0 },
    { type: "pick-selected", pickId: "pick-2", at: 0.1 },
  ]);
  assert.equal(result.passed, false);
  assert.equal(result.violations.length, 1);
});

test("dispatch fencing checker rejects stale generation and unknown endpoint", () => {
  const result = checkDispatchGenerationFencing([
    {
      type: "resolver-update-accepted",
      generation: 2,
      policyRevision: 2,
      endpointIds: ["b", "c"],
    },
    {
      type: "attempt-dispatched",
      requestId: "rpc-1",
      generation: 1,
      policyRevision: 1,
      endpointId: "a",
    },
    {
      type: "attempt-dispatched",
      requestId: "rpc-2",
      generation: 2,
      policyRevision: 2,
      endpointId: "ghost",
    },
  ]);
  assert.equal(result.passed, false);
  assert.equal(result.violations.length, 4);
});

test("memory checker rejects usage above a fixed cap", () => {
  const result = checkMemoryBounds({
    limits: { maxWaitingRpcs: 256, maxTraceEvents: 20000 },
    usage: { waitingRpcs: 257, traceEvents: 10 },
  });
  assert.equal(result.passed, false);
  assert.ok(result.violations.some((violation) => violation.usageKey === "waitingRpcs"));
});
