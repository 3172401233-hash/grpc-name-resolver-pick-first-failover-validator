# Generation-fenced pick-first failover validator

This project is a deterministic Node.js 24 ESM reference and validator for
the race described in the task: DNS/resolver updates, pick-first connection
failure, exponential-backoff reconnect, and RPC retries arrive concurrently.

It does not modify an external gRPC implementation. Instead, it implements the
client routing state machine with a virtual clock and scripted transport, then
runs a long chaos workload and checks the required invariants directly. The
same state machine is exercised by `node:test`, including negative checks for
the validators.

## Core invariant

A routing decision is valid only when one complete, immutable resolver
generation and its LB policy are active. Every RPC attempt receives a frozen
`PickTicket` containing `generation`, `policyRevision`, endpoint id, and
subchannel id. The router revalidates that ticket immediately before dispatch.

### 1. Complete generation fencing

`ResolverSnapshot` contains the ordered endpoint set, unique endpoint ids,
and normalized `pick_first` policy. A generation is accepted only when its
number is greater than the active generation. A delayed old push is counted as
`staleUpdatesRejected` and never reaches the pool or picker.

The chaos timeline sends generation 1 after generation 2 and generation 2
after generation 3. Both stale pushes are rejected.

### 2. Removed addresses are purged immediately

`SubchannelPool.apply` shuts down every subchannel from the previous generation,
cancels its backoff timer, closes its connection, and clears the endpoint
index before installing the new snapshot. Removed endpoint ids therefore have
no current subchannel and cannot be selected by a new RPC or reactivated by an
old push.

### 3. Old failure state cannot mark a new endpoint forever

Each subchannel belongs to exactly one generation. A newly added endpoint
starts in `IDLE`; one scripted connect failure moves it to
`TRANSIENT_FAILURE`, schedules a bounded exponential backoff, and reconnects.
The default backoff is 20 ms initial, multiplier 2, and 200 ms maximum in
virtual time. The test for `primary-d` asserts that its first failure is
followed by `READY` on the second attempt.

### 4. One active pick and fast failover

`PickFirstPicker` keeps exactly one active ticket. Replacing a generation or
losing the active subchannel emits a revocation before the next selection.
`pick_first` chooses the first `READY` endpoint in snapshot order. If the
active connection closes, the picker clears the ticket and selects the next
ready endpoint synchronously. Recovered endpoints become ready but do not
replace a still-valid active pick.

The trace checker reconstructs pick selection/revocation events and fails if
two picks are open at once.

### 5. Retries stay inside the validated LB path

A logical request has one current attempt at a time. A retry is scheduled only
after the previous attempt settles with a retryable failure and the request
still has budget and deadline. Each retry passes through `RpcRouter.pump` and
gets a fresh ticket. A ticket is dispatched only if its generation, policy
revision, endpoint, subchannel, and `READY` state all match the active
snapshot. A validation failure increments both `policyViolations` and
`policyViolatingRetries`; the acceptance run requires both to be zero.

This prevents overlapping attempts to the same logical request and prevents a
retry from using a stale endpoint or a partially updated policy.

### 6. Fixed memory ceilings

All persistent structures use explicit caps:

- resolver endpoint set: 32 per generation;
- subchannels/connections/endpoint index: 64;
- waiting RPC queue: 256;
- active request records: 4096;
- trace ring: 20,000 events;
- virtual pending timers: 1,024;
- switch-latency samples: 256.

`BoundedMap` throws `CapacityError` when a new key exceeds its hard cap,
`BoundedQueue` applies backpressure, and `BoundedRingBuffer` keeps a fixed
event window. Each client reports actual usage against every limit.

### 7. Independent unaffected client

The validator runs a second `bystander` client with stable endpoints and a
separate network. It receives no injected disconnect or stale replay and must
finish with 100% success, zero policy violations, and bounded memory.

## Deterministic acceptance scenario

The default validation run uses virtual time and no real sleeps:

- primary client: 1,600 RPCs at a 2.5 ms start interval;
- bystander client: 600 RPCs at a 6 ms start interval;
- `t=1.0s`: disconnect current `primary-a`;
- `t=1.2s`: publish generation 2 `[b, c, d]`, removing `a`; `d` has one
  scripted transient connect failure;
- `t=1.3s`: replay stale generation 1 `[a, b, c]`;
- `t=1.6s`: disconnect current `primary-b`;
- `t=2.0s`: disconnect current `primary-c`, forcing a move to recovered `d`;
- `t=2.4s`: publish generation 3 `[d, e]`;
- `t=2.7s`: replay stale generation 2 `[b, c, d]`.

The checked thresholds are:

- address/pick switch latency at most 2 seconds;
- normal RPC success rate at least 99.9%;
- LB-policy-violating retries equal to zero;
- no overlapping active picks;
- every dispatched attempt matches the active generation and endpoint set;
- stale updates rejected;
- every memory usage value within its fixed cap;
- the unaffected client continues normally.

The committed test run records 22 passing Node tests. The CLI exits nonzero if
any invariant check fails.

## Layout

- `src/resolver.js` — immutable complete resolver generations and source.
- `src/limits.js` — fixed caps and SLO thresholds.
- `src/clock.js` — deterministic virtual timer scheduler.
- `src/bounds.js` — hard-capped maps, queues, and ring buffers.
- `src/network.js` — scripted fake gRPC transport and faults.
- `src/subchannel.js` — subchannel state machine and bounded backoff.
- `src/pool.js` — generation-scoped subchannel reconciliation.
- `src/pickFirst.js` — single-active-pick pick-first selector.
- `src/router.js` — RPC attempts, retries, tickets, and policy validation.
- `src/client.js` — client facade, metrics, trace, and memory report.
- `src/invariants.js` — pure trace/memory/SLO checks.
- `src/workload.js` — clock-driven concurrent-ish workload generator.
- `src/validate.js` — chaos scenario and report assembly.
- `bin/validate.js` — human/JSON validator entry point.
- `test/*.test.js` — unit, invariant, chaos, and CLI tests.
