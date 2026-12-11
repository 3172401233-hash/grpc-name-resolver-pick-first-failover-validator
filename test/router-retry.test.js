import test from "node:test";
import assert from "node:assert/strict";
import { CapacityError } from "../src/bounds.js";
import { createTestClient, flushMicrotasks } from "../src/testing.js";

test("RPC succeeds on the active generation and records one attempt", async () => {
  const { clock, client } = createTestClient({ rpcDelaySeconds: 0.01 });
  client.publish([{ id: "a" }]);
  clock.advance(0.03);

  const resultPromise = client.call({ method: "Ping" });
  clock.advance(0.05);
  await flushMicrotasks();
  const result = await resultPromise;

  assert.equal(result.ok, true);
  assert.equal(result.endpointId, "a");
  assert.equal(result.attempts, 1);
  assert.equal(client.metrics.policyViolations, 0);
  assert.equal(client.metrics.rpcSucceeded, 1);
});

test("connection failure retries on a fenced valid ticket without overlapping attempts", async () => {
  const { clock, client } = createTestClient({
    connectDelaySeconds: 0.01,
    rpcDelaySeconds: 0.05,
    config: { retryDelaySeconds: 0.01, maxAttempts: 4 },
  });
  client.publish([{ id: "a" }]);
  clock.advance(0.03);
  assert.equal(client.picker.active.endpointId, "a");

  const resultPromise = client.call({ method: "RetryPing" });
  clock.advance(0.01);
  client.injectDisconnect("a", "test connection reset");
  clock.advance(0.12);
  await flushMicrotasks();
  const result = await resultPromise;

  assert.equal(result.ok, true, result.error);
  assert.equal(result.attempts, 2);
  assert.equal(result.endpointId, "a");
  assert.equal(client.metrics.retryAttempts, 1);
  assert.equal(client.metrics.policyViolations, 0);
  assert.equal(client.metrics.policyViolatingRetries, 0);

  const request = [...client.router.requests.values()][0];
  assert.equal(request.attempts.length, 2);
  assert.ok(request.attempts.every((attempt) => attempt.settled));
  assert.equal(request.currentAttempt?.settled, true);
});

test("waiting RPC queue has a hard cap and applies backpressure", () => {
  const { client } = createTestClient({
    limits: { maxWaitingRpcs: 2 },
  });
  client.publish([{ id: "slow-a" }]);
  client.call({ index: 1 });
  client.call({ index: 2 });
  assert.throws(() => client.call({ index: 3 }), CapacityError);
  assert.equal(client.router.waiting.size, 2);
});

test("every dispatched attempt ticket matches the active snapshot", async () => {
  const { clock, client } = createTestClient({ rpcDelaySeconds: 0.005 });
  client.publish([{ id: "a" }, { id: "b" }]);
  clock.advance(0.02);
  const results = [];
  for (let index = 0; index < 20; index += 1) {
    results.push(client.call({ index }));
  }
  clock.advance(0.2);
  await flushMicrotasks();
  const resolved = await Promise.all(results);
  assert.ok(resolved.every((result) => result.ok));
  assert.equal(client.metrics.policyViolations, 0);
  const dispatches = client.trace.toArray().filter((event) => event.type === "attempt-dispatched");
  assert.ok(dispatches.length >= 20);
  for (const event of dispatches) {
    assert.equal(event.generation, client.activeGeneration);
    assert.ok(client.activeSnapshot.hasEndpoint(event.endpointId));
  }
});
