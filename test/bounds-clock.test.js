import test from "node:test";
import assert from "node:assert/strict";
import {
  BoundedMap,
  BoundedQueue,
  BoundedRingBuffer,
  CapacityError,
} from "../src/bounds.js";
import { VirtualClock } from "../src/clock.js";

test("BoundedMap enforces a hard capacity and allows replacement", () => {
  const map = new BoundedMap(2);
  map.set("a", 1);
  map.set("b", 2);
  assert.throws(() => map.set("c", 3), CapacityError);
  map.set("a", 10);
  assert.equal(map.get("a"), 10);
  assert.equal(map.size, 2);
  map.delete("b");
  map.set("c", 3);
  assert.equal(map.get("c"), 3);
});

test("BoundedQueue applies backpressure at its hard capacity", () => {
  const queue = new BoundedQueue(2);
  queue.push("one");
  queue.push("two");
  assert.throws(() => queue.push("three"), CapacityError);
  assert.equal(queue.shift(), "one");
  queue.push("three");
  assert.deepEqual(queue.toArray(), ["two", "three"]);
});

test("BoundedRingBuffer retains only the newest fixed-size window", () => {
  const ring = new BoundedRingBuffer(3);
  for (let index = 1; index <= 5; index += 1) ring.push({ index });
  assert.equal(ring.size, 3);
  assert.equal(ring.dropped, 2);
  assert.deepEqual(ring.toArray().map((item) => item.index), [3, 4, 5]);
});

test("VirtualClock executes timers in time and sequence order", () => {
  const clock = new VirtualClock();
  const calls = [];
  clock.setTimeout(0.05, () => calls.push("late"));
  clock.setTimeout(0.01, () => calls.push("early"));
  clock.setTimeout(0.01, () => calls.push("same-time"));

  clock.advance(0.02);
  assert.equal(clock.now, 0.02);
  assert.deepEqual(calls, ["early", "same-time"]);

  clock.advance(0.04);
  assert.deepEqual(calls, ["early", "same-time", "late"]);
});

test("VirtualClock cancellation prevents a timer from running", () => {
  const clock = new VirtualClock();
  let called = false;
  const timerId = clock.setTimeout(0.01, () => { called = true; });
  clock.clearTimeout(timerId);
  clock.advance(0.05);
  assert.equal(called, false);
  assert.equal(clock.pendingTimerCount, 0);
});
