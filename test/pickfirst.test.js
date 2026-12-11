import test from "node:test";
import assert from "node:assert/strict";
import { checkSingleActivePick } from "../src/invariants.js";
import { createTestClient } from "../src/testing.js";

test("pick-first selects the first ready endpoint in resolver order", () => {
  const { clock, client } = createTestClient();
  client.publish([
    { id: "a", address: "127.0.0.1:1" },
    { id: "b", address: "127.0.0.1:2" },
    { id: "c", address: "127.0.0.1:3" },
  ]);
  clock.advance(0.03);
  assert.equal(client.picker.active.endpointId, "a");
  assert.equal(client.picker.active.generation, 1);
  assert.equal(checkSingleActivePick(client.trace.toArray()).passed, true);
});

test("active pick failure moves immediately to the next ready endpoint", () => {
  const { clock, client } = createTestClient();
  client.publish([{ id: "a" }, { id: "b" }, { id: "c" }]);
  clock.advance(0.03);

  client.injectDisconnect("a");
  assert.equal(client.picker.active.endpointId, "b");
  const failureSample = client.picker.switchLatencies.find(
    (sample) => sample.kind === "failure-to-pick",
  );
  assert.ok(failureSample);
  assert.equal(failureSample.latencySeconds, 0);
  assert.ok(client.picker.maxSwitchLatencySeconds <= 2);

  client.injectDisconnect("b");
  assert.equal(client.picker.active.endpointId, "c");
  assert.equal(checkSingleActivePick(client.trace.toArray()).passed, true);
});

test("recovering old picks do not create a second active pick", () => {
  const { clock, client } = createTestClient();
  client.publish([{ id: "a" }, { id: "b" }, { id: "c" }]);
  clock.advance(0.03);
  client.injectDisconnect("a");
  client.injectDisconnect("b");
  assert.equal(client.picker.active.endpointId, "c");
  const pickSequenceAfterFailover = client.picker.pickSequence;

  clock.advance(0.2);
  assert.equal(client.picker.active.endpointId, "c");
  assert.equal(client.picker.pickSequence, pickSequenceAfterFailover);
  const trace = client.trace.toArray();
  assert.equal(checkSingleActivePick(trace).passed, true);
  const selected = trace.filter((event) => event.type === "pick-selected");
  assert.deepEqual(selected.map((event) => event.endpointId), ["a", "b", "c"]);
});

test("generation update atomically replaces the picker generation", () => {
  const { clock, client } = createTestClient();
  client.publish([{ id: "a" }, { id: "b" }]);
  clock.advance(0.03);
  assert.equal(client.picker.active.generation, 1);

  client.publish([{ id: "b" }, { id: "c" }]);
  assert.equal(client.picker.active, null);
  clock.advance(0.03);
  assert.equal(client.picker.active.generation, 2);
  assert.equal(client.picker.active.endpointId, "b");
  assert.equal(checkSingleActivePick(client.trace.toArray()).passed, true);
});
