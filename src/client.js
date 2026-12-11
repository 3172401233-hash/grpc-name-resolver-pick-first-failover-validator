import { BoundedMap, BoundedRingBuffer } from "./bounds.js";
import { DEFAULT_LIMITS } from "./limits.js";
import { NameResolver } from "./resolver.js";
import { SubchannelPool } from "./pool.js";
import { PickFirstPicker } from "./pickFirst.js";
import { RpcRouter } from "./router.js";

export class GrpcClient {
  constructor({ name = "grpc-client", clock, network, limits = DEFAULT_LIMITS, config = {} } = {}) {
    if (!clock || !network) throw new Error("GrpcClient requires clock and network");
    this.name = name;
    this.clock = clock;
    this.network = network;
    this.limits = limits;
    this.config = config;
    this.trace = new BoundedRingBuffer(limits.maxTraceEvents);
    this.eventSequence = 0;
    this.activeSnapshot = null;
    this.activeGeneration = 0;
    this.metrics = {
      rpcStarted: 0,
      rpcSucceeded: 0,
      rpcFailed: 0,
      attemptDispatches: 0,
      attemptFailures: 0,
      retryAttempts: 0,
      policyViolations: 0,
      policyViolatingRetries: 0,
      staleUpdatesRejected: 0,
      staleSubchannelEventsFenced: 0,
      generationSwitches: 0,
      endpointAttempts: new BoundedMap(limits.maxSubchannels),
    };

    this.resolver = new NameResolver({
      clock,
      limits,
      onUpdate: (snapshot) => this.receiveUpdate(snapshot, { source: "resolver" }),
    });
    this.pool = new SubchannelPool({
      clock,
      network,
      limits,
      onStateChange: (subchannel, previous, next, details) =>
        this.handleSubchannelState(subchannel, previous, next, details),
    });
    this.picker = new PickFirstPicker({
      clock,
      limits,
      emit: (type, payload) => this.emit(type, payload),
    });
    this.router = new RpcRouter({
      clock,
      network,
      limits,
      picker: this.picker,
      pool: this.pool,
      getSnapshot: () => this.activeSnapshot,
      emit: (type, payload) => this.emit(type, payload),
      metrics: this.metrics,
      config,
    });
  }

  emit(type, payload = {}) {
    this.eventSequence += 1;
    const event = {
      seq: this.eventSequence,
      client: this.name,
      type,
      at: this.clock.now,
      ...payload,
    };
    this.trace.push(event);
    return event;
  }

  publish(endpoints, policy = {}, options = {}) {
    return this.resolver.publish(endpoints, policy, options);
  }

  receiveUpdate(snapshot, { source = "external" } = {}) {
    if (snapshot.generation <= this.activeGeneration) {
      this.metrics.staleUpdatesRejected += 1;
      this.emit("resolver-update-rejected", {
        source,
        generation: snapshot.generation,
        activeGeneration: this.activeGeneration,
        endpointIds: snapshot.endpointIds,
      });
      return { accepted: false, reason: "stale-generation" };
    }

    this.picker.clear("before-resolver-generation-update");
    this.activeSnapshot = snapshot;
    this.activeGeneration = snapshot.generation;
    this.metrics.generationSwitches += 1;
    this.emit("resolver-update-accepted", {
      source,
      generation: snapshot.generation,
      policyRevision: snapshot.policyRevision,
      endpointIds: snapshot.endpointIds,
      policy: snapshot.policy,
    });

    this.pool.apply(snapshot);
    this.picker.bind(snapshot, this.pool);
    this.router.pump();
    return { accepted: true, generation: snapshot.generation };
  }

  handleSubchannelState(subchannel, previousState, nextState, details) {
    if (this.pool.get(subchannel.id) !== subchannel) {
      this.metrics.staleSubchannelEventsFenced += 1;
      this.emit("stale-subchannel-event-fenced", {
        subchannelId: subchannel.id,
        generation: subchannel.generation,
        endpointId: subchannel.endpointId,
        previousState,
        nextState,
        details,
      });
      return;
    }

    this.emit("subchannel-state", {
      ...subchannel.status(),
      previousState,
      nextState,
      details,
    });
    if (this.activeSnapshot) {
      this.picker.onSubchannelState(subchannel, nextState, {
        snapshot: this.activeSnapshot,
        pool: this.pool,
      });
    }
    this.router.pump();
  }

  call(payload, options) {
    return this.router.call(payload, options);
  }

  injectDisconnect(endpointId, reason) {
    return this.pool.disconnectEndpoint(endpointId, reason);
  }

  memoryReport() {
    return {
      client: this.name,
      limits: { ...this.limits },
      usage: {
        resolverGenerations: this.activeGeneration,
        endpointsPerGeneration: this.activeSnapshot?.endpoints.length ?? 0,
        subchannels: this.pool.subchannels.size,
        backoffTimers: this.pool.countBackoffTimers(),
        waitingRpcs: this.router.waiting.size,
        activeRpcs: this.router.activeRequestCount,
        requestRecords: this.router.requests.size,
        policyStates: this.picker.active ? 1 : 0,
        traceEvents: this.trace.size,
        pendingTimers: this.clock.pendingTimerCount,
        switchSamples: this.picker.switchSamples.size,
      },
    };
  }

  summary(results = []) {
    const completed = results.length;
    const succeeded = results.filter((result) => result.ok).length;
    const failed = completed - succeeded;
    const endpointAttempts = Object.fromEntries(this.metrics.endpointAttempts);
    return {
      client: this.name,
      completedRequests: completed,
      succeededRequests: succeeded,
      failedRequests: failed,
      successRate: completed ? Number((succeeded / completed).toFixed(6)) : 0,
      rpcStarted: this.metrics.rpcStarted,
      attemptDispatches: this.metrics.attemptDispatches,
      retryAttempts: this.metrics.retryAttempts,
      policyViolations: this.metrics.policyViolations,
      policyViolatingRetries: this.metrics.policyViolatingRetries,
      staleUpdatesRejected: this.metrics.staleUpdatesRejected,
      staleSubchannelEventsFenced: this.metrics.staleSubchannelEventsFenced,
      generationSwitches: this.metrics.generationSwitches,
      maxSwitchLatencySeconds: this.picker.maxSwitchLatencySeconds,
      switchLatencies: this.picker.switchLatencies,
      endpointAttempts,
      memory: this.memoryReport(),
    };
  }
}
