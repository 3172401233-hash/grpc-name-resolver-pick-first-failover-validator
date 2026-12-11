import test from "node:test";
import assert from "node:assert/strict";
import { ResolverSnapshot, NameResolver } from "../src/resolver.js";
import { VirtualClock } from "../src/clock.js";
import { checkSingleActivePick } from "../src/invariants.js";
import { createTestClient } from "../src/testing.js";

test("resolver snapshots reject incomplete, duplicate, or oversized sets", () => {
  const clock = new VirtualClock();
  assert.throws(() => new ResolverSnapshot({ generation: 1, endpoints: [] }));
  assert.throws(() => new ResolverSnapshot({
    generation: 1,
    endpoints: [{ id: "a" }, { id: "a" }],
  }));
  assert.throws(() => new ResolverSnapshot({
    generation: 1,
    endpoints: [{ id: "a" }],
    limits: { maxEndpointsPerGeneration: 0 },
  }));
  const snapshot = new ResolverSnapshot({
    generation: 7,
    endpoints: [{ id: "a", address: "127.0.0.1:1" }],
    policy: { initialBackoffSeconds: 0.1 },
  });
  assert.equal(snapshot.policy.name, "pick_first");
  assert.equal(snapshot.policy.initialBackoffSeconds, 0.1);
  assert.deepEqual(snapshot.endpointIds, ["a"]);
  assert.throws(() => { snapshot.generation = 8; }, TypeError);
});

test("NameResolver assigns monotonic generations and supports delayed delivery", () => {
  const clock = new VirtualClock();
  const updates = [];
  const resolver = new NameResolver({ clock, onUpdate: (snapshot) => updates.push(snapshot.generation) });
  resolver.publish([{ id: "a" }]);
  resolver.publish([{ id: "b" }], {}, { delaySeconds: 0.03 });
  assert.deepEqual(updates, [1]);
  clock.advance(0.02);
  assert.deepEqual(updates, [1]);
  clock.advance(0.02);
  assert.deepEqual(updates, [1, 2]);
});

test("stale resolver generation cannot reactivate removed endpoints", () => {
  const { clock, client } = createTestClient();
  const generationOne = client.publish([
    { id: "primary-a", address: "10.0.0.1:8443" },
    { id: "primary-b", address: "10.0.0.2:8443" },
  ]);
  clock.advance(0.03);
  assert.equal(client.picker.active.endpointId, "primary-a");
  const oldSubchannel = client.pool.getByEndpoint("primary-a");
  assert.equal(oldSubchannel.state, "READY");

  client.publish([
    { id: "primary-b", address: "10.0.0.2:8443" },
    { id: "primary-c", address: "10.0.0.3:8443" },
  ]);
  clock.advance(0.03);

  assert.equal(client.activeGeneration, 2);
  assert.equal(client.picker.active.generation, 2);
  assert.equal(client.picker.active.endpointId, "primary-b");
  assert.equal(client.pool.getByEndpoint("primary-a"), undefined);
  assert.equal(oldSubchannel.state, "SHUTDOWN");
  assert.equal(client.pool.subchannels.size, 2);

  const rejected = client.receiveUpdate(generationOne, { source: "late-dns" });
  assert.deepEqual(rejected, { accepted: false, reason: "stale-generation" });
  assert.equal(client.metrics.staleUpdatesRejected, 1);
  assert.equal(client.activeGeneration, 2);
  assert.equal(client.activeSnapshot.hasEndpoint("primary-a"), false);
  assert.equal(client.pool.getByEndpoint("primary-a"), undefined);
  assert.equal(checkSingleActivePick(client.trace.toArray()).passed, true);
});

test("a new endpoint's single transient failure recovers through bounded backoff", () => {
  const { clock, network, client } = createTestClient();
  client.publish([
    { id: "primary-b" },
    { id: "primary-c" },
  ]);
  network.configureConnectFailures("primary-c", 1);
  clock.advance(0.015);

  const failingC = client.pool.getByEndpoint("primary-c");
  assert.equal(failingC.state, "TRANSIENT_FAILURE");
  assert.ok(failingC.backoffTimerId != null);

  clock.advance(0.06);
  assert.equal(failingC.state, "READY");
  assert.equal(failingC.attempts, 2);
  assert.equal(failingC.backoffSeconds, client.activeSnapshot.policy.initialBackoffSeconds);

  client.injectDisconnect("primary-b");
  assert.equal(client.picker.active.endpointId, "primary-c");
  assert.ok(client.picker.maxSwitchLatencySeconds <= 2);
  assert.equal(checkSingleActivePick(client.trace.toArray()).passed, true);
});
