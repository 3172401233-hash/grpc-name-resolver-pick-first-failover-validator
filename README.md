# gRPC Name Resolver Pick-First Failover Validator

Zero-dependency Node.js 24 ESM implementation and deterministic validator for
generation-fenced DNS/resolver updates, pick-first disconnect failover,
bounded backoff, and LB-policy-safe retries.

## Run

```bash
node --version
npm test
npm run validate
npm run validate:json
```

`npm test` runs 22 `node:test` cases. `npm run validate` runs the full
deterministic chaos scenario and prints PASS/FAIL for every invariant; it
exits `1` if any check fails. `npm run validate:json` prints the structured
report used by automation.

## What it verifies

- Each accepted resolver update is one immutable generation containing the
  complete endpoint set and `pick_first` policy.
- Old resolver generations are rejected and cannot reactivate deleted
  addresses or overwrite current state.
- New endpoints with one transient connect failure recover through bounded
  backoff instead of remaining in `TRANSIENT_FAILURE`.
- A failed active pick switches synchronously to the first ready endpoint,
  with sampled switch latency below the 2-second limit.
- The picker has at most one active pick across updates, disconnects, and
  reconnection.
- Every RPC retry uses a fresh ticket validated against the active generation,
  policy revision, endpoint, and subchannel; policy-violating retries are
  counted and required to be zero.
- Resolver, subchannel, backoff timer, waiting RPC, request-record, policy,
  trace, and pending-timer state all have explicit fixed caps.
- A separate unaffected client continues its workload with 100% success.

The default chaos run exercises 1,600 primary RPCs and 600 bystander RPCs over
virtual time, including two stale resolver replays, three active disconnects,
one transient new-endpoint failure, and three accepted generations. The
current deterministic result is 2,200/2,200 successful RPCs, zero policy
violations, two stale pushes rejected, and maximum measured switch latency
0.01 seconds.

## Implementation map

- `src/resolver.js` — `ResolverSnapshot`, monotonic `NameResolver`.
- `src/client.js` — generation acceptance, trace, metrics, memory report.
- `src/pool.js` — generation-scoped subchannel pool and removal.
- `src/subchannel.js` — `IDLE`, `CONNECTING`, `READY`,
  `TRANSIENT_FAILURE`, `SHUTDOWN` with capped exponential backoff.
- `src/pickFirst.js` — ordered pick-first selection and single active ticket.
- `src/router.js` — RPC queue, sequential attempts, retries, ticket checks.
- `src/network.js` — deterministic scripted connections and RPC responses.
- `src/clock.js` — virtual clock and ordered timers.
- `src/bounds.js` — `BoundedMap`, `BoundedQueue`, `BoundedRingBuffer`.
- `src/invariants.js` — reusable trace, fencing, pick, and memory checks.
- `src/validate.js` — end-to-end chaos scenario and report.
- `DESIGN.md` — protocol rationale, timeline, and correctness argument.

The transport is an in-process deterministic model rather than a live gRPC
socket. This makes the race reproducible without external DNS, containers, or
network flakiness while keeping the routing state transitions and acceptance
numbers directly testable.
