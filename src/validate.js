import { VirtualClock, drainMicrotasks } from "./clock.js";
import { FakeBackendNetwork } from "./network.js";
import { GrpcClient } from "./client.js";
import { runWorkload } from "./workload.js";
import { runInvariantChecks } from "./invariants.js";
import { ACCEPTANCE, DEFAULT_LIMITS } from "./limits.js";

const PICK_FIRST_POLICY = Object.freeze({
  name: "pick_first",
  switchTimeoutSeconds: 2,
  initialBackoffSeconds: 0.02,
  maxBackoffSeconds: 0.2,
  backoffMultiplier: 2,
});

const PRIMARY_GENERATION_1 = Object.freeze([
  { id: "primary-a", address: "10.20.0.11:8443" },
  { id: "primary-b", address: "10.20.0.12:8443" },
  { id: "primary-c", address: "10.20.0.13:8443" },
]);

const PRIMARY_GENERATION_2 = Object.freeze([
  { id: "primary-b", address: "10.20.0.12:8443" },
  { id: "primary-c", address: "10.20.0.13:8443" },
  { id: "primary-d", address: "10.20.0.14:8443" },
]);

const PRIMARY_GENERATION_3 = Object.freeze([
  { id: "primary-d", address: "10.20.0.14:8443" },
  { id: "primary-e", address: "10.20.0.15:8443" },
]);

const BYSTANDER_ENDPOINTS = Object.freeze([
  { id: "bystander-1", address: "10.30.0.21:8443" },
  { id: "bystander-2", address: "10.30.0.22:8443" },
]);

export async function runValidation(options = {}) {
  const primaryRpcCount = options.primaryRpcs ?? 1600;
  const bystanderRpcCount = options.bystanderRpcs ?? 600;
  const limits = { ...DEFAULT_LIMITS, ...(options.limits ?? {}) };

  const clock = new VirtualClock(0, limits.maxPendingTimers);
  const primaryNetwork = new FakeBackendNetwork(clock, {
    limits,
    connectDelaySeconds: 0.01,
    rpcDelaySeconds: 0.02,
  });
  const bystanderNetwork = new FakeBackendNetwork(clock, {
    limits,
    connectDelaySeconds: 0.005,
    rpcDelaySeconds: 0.01,
  });

  const primary = new GrpcClient({
    name: "primary",
    clock,
    network: primaryNetwork,
    limits,
    config: {
      deadlineSeconds: 5,
      maxAttempts: 6,
      retryDelaySeconds: 0.01,
    },
  });
  const bystander = new GrpcClient({
    name: "bystander",
    clock,
    network: bystanderNetwork,
    limits,
    config: {
      deadlineSeconds: 5,
      maxAttempts: 6,
      retryDelaySeconds: 0.01,
    },
  });

  primaryNetwork.configureConnectFailures("primary-d", 1);
  const generationOne = primary.publish(PRIMARY_GENERATION_1, PICK_FIRST_POLICY);
  bystander.publish(BYSTANDER_ENDPOINTS, PICK_FIRST_POLICY);

  let generationTwo = null;
  const chaosEvents = [];
  const scheduleChaos = (atSeconds, label, action) => {
    chaosEvents.push({ atSeconds, label });
    clock.setTimeout(atSeconds, action);
  };

  scheduleChaos(1.0, "pick-first active primary-a disconnects", () => {
    primary.injectDisconnect("primary-a", "active pick connection reset");
  });
  scheduleChaos(1.2, "resolver generation 2 removes primary-a and adds primary-d", () => {
    generationTwo = primary.publish(PRIMARY_GENERATION_2, PICK_FIRST_POLICY);
  });
  scheduleChaos(1.3, "delayed old generation 1 push replays primary-a", () => {
    primary.receiveUpdate(generationOne, { source: "delayed-dns-push" });
  });
  scheduleChaos(1.6, "current generation-2 pick primary-b disconnects", () => {
    primary.injectDisconnect("primary-b", "generation-2 active connection reset");
  });
  scheduleChaos(2.0, "current generation-2 pick primary-c disconnects", () => {
    primary.injectDisconnect("primary-c", "generation-2 failover connection reset");
  });
  scheduleChaos(2.4, "resolver generation 3 selects primary-d and adds primary-e", () => {
    primary.publish(PRIMARY_GENERATION_3, PICK_FIRST_POLICY);
  });
  scheduleChaos(2.7, "old generation 2 push replays removed primary-b and primary-c", () => {
    primary.receiveUpdate(generationTwo, { source: "old-resolver-replay" });
  });

  const workloads = Promise.all([
    runWorkload(primary, {
      count: primaryRpcCount,
      startIntervalSeconds: 0.0025,
      payloadPrefix: "primary",
    }),
    runWorkload(bystander, {
      count: bystanderRpcCount,
      startIntervalSeconds: 0.006,
      payloadPrefix: "bystander",
    }),
  ]);

  let workloadSettled = false;
  workloads.then(
    () => { workloadSettled = true; },
    () => { workloadSettled = true; },
  );

  for (let iteration = 0; iteration < 2000 && !workloadSettled; iteration += 1) {
    clock.advance(0.02);
    await drainMicrotasks();
  }
  if (!workloadSettled) {
    throw new Error("validation workload did not finish within 40 virtual seconds");
  }

  const [primaryResults, bystanderResults] = await workloads;
  const primarySummary = primary.summary(primaryResults);
  const bystanderSummary = bystander.summary(bystanderResults);
  const checks = runInvariantChecks([
    { client: primary, summary: primarySummary, expectedStaleRejections: 2 },
    { client: bystander, summary: bystanderSummary, expectedStaleRejections: 0 },
  ]);

  return {
    ok: checks.every((check) => check.passed),
    acceptance: ACCEPTANCE,
    limits,
    virtualTimeSeconds: Number(clock.now.toFixed(6)),
    chaosEvents,
    totals: {
      primaryRequests: primarySummary.completedRequests,
      primarySucceeded: primarySummary.succeededRequests,
      bystanderRequests: bystanderSummary.completedRequests,
      bystanderSucceeded: bystanderSummary.succeededRequests,
    },
    clients: {
      primary: primarySummary,
      bystander: bystanderSummary,
    },
    checks,
  };
}
