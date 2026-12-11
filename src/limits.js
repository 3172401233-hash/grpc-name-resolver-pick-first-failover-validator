export const DEFAULT_LIMITS = Object.freeze({
  maxResolverGenerations: 8,
  maxEndpointsPerGeneration: 32,
  maxSubchannels: 64,
  maxBackoffTimers: 64,
  maxWaitingRpcs: 256,
  maxActiveRpcs: 512,
  maxRequestRecords: 4096,
  maxPolicyStates: 8,
  maxTraceEvents: 20000,
  maxPendingTimers: 1024,
  maxSwitchSamples: 256,
});

export const ACCEPTANCE = Object.freeze({
  switchTimeoutSeconds: 2,
  minSuccessRate: 0.999,
  maxPolicyViolations: 0,
});

export const MEMORY_LIMIT_KEYS = Object.freeze({
  resolverGenerations: "maxResolverGenerations",
  endpointsPerGeneration: "maxEndpointsPerGeneration",
  subchannels: "maxSubchannels",
  backoffTimers: "maxBackoffTimers",
  waitingRpcs: "maxWaitingRpcs",
  activeRpcs: "maxActiveRpcs",
  requestRecords: "maxRequestRecords",
  policyStates: "maxPolicyStates",
  traceEvents: "maxTraceEvents",
  pendingTimers: "maxPendingTimers",
  switchSamples: "maxSwitchSamples",
});
