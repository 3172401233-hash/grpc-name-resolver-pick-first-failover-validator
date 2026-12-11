import { DEFAULT_LIMITS } from "./limits.js";

export function normalizePickFirstPolicy(policy = {}) {
  const number = (value, fallback) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  };
  return Object.freeze({
    name: "pick_first",
    switchTimeoutSeconds: number(policy.switchTimeoutSeconds, 2),
    initialBackoffSeconds: number(policy.initialBackoffSeconds, 0.02),
    maxBackoffSeconds: number(policy.maxBackoffSeconds, 0.2),
    backoffMultiplier: number(policy.backoffMultiplier, 2),
  });
}

export class ResolverSnapshot {
  constructor({
    generation,
    policyRevision = generation,
    endpoints,
    policy = {},
    receivedAt = null,
    limits = DEFAULT_LIMITS,
  }) {
    if (!Number.isSafeInteger(generation) || generation <= 0) {
      throw new RangeError("resolver generation must be a positive integer");
    }
    if (!Array.isArray(endpoints) || endpoints.length === 0) {
      throw new Error("a complete resolver generation must contain endpoints");
    }
    if (endpoints.length > limits.maxEndpointsPerGeneration) {
      throw new RangeError(
        `endpoint count ${endpoints.length} exceeds cap ${limits.maxEndpointsPerGeneration}`,
      );
    }

    const normalizedEndpoints = endpoints.map((endpoint, index) => {
      const fallbackId = `endpoint-${index + 1}`;
      const id = String(endpoint.id ?? endpoint.address ?? fallbackId);
      const address = String(endpoint.address ?? endpoint.id ?? fallbackId);
      if (!id || !address || id === "undefined" || address === "undefined") {
        throw new Error(`endpoint at index ${index} has no valid id/address`);
      }
      return Object.freeze({ id, address, ...(endpoint.metadata ?? {}) });
    });

    const ids = new Set(normalizedEndpoints.map((endpoint) => endpoint.id));
    if (ids.size !== normalizedEndpoints.length) {
      throw new Error("resolver endpoints must have unique ids");
    }

    this.generation = generation;
    this.policyRevision = Number.isSafeInteger(policyRevision) ? policyRevision : generation;
    this.endpoints = Object.freeze(normalizedEndpoints);
    this.endpointIds = Object.freeze([...ids]);
    this.policy = normalizePickFirstPolicy(policy);
    this.receivedAt = receivedAt;
    Object.freeze(this);
  }

  hasEndpoint(endpointId) {
    return this.endpointIds.includes(endpointId);
  }
}

export class NameResolver {
  constructor({ clock, limits = DEFAULT_LIMITS, onUpdate } = {}) {
    if (!clock) throw new Error("NameResolver requires a VirtualClock");
    this.clock = clock;
    this.limits = limits;
    this.onUpdate = onUpdate ?? (() => {});
    this.sequence = 0;
    this.latest = null;
    this.publishCount = 0;
  }

  publish(endpoints, policy = {}, options = {}) {
    this.sequence += 1;
    const snapshot = new ResolverSnapshot({
      generation: this.sequence,
      policyRevision: this.sequence,
      endpoints,
      policy,
      receivedAt: this.clock.now,
      limits: this.limits,
    });
    this.latest = snapshot;
    this.publishCount += 1;

    if (options.delaySeconds) {
      this.clock.setTimeout(options.delaySeconds, () => this.deliver(snapshot));
    } else {
      this.deliver(snapshot);
    }
    return snapshot;
  }

  deliver(snapshot) {
    this.onUpdate(snapshot);
  }
}
