import { BoundedMap, BoundedQueue, CapacityError } from "./bounds.js";
import { GrpcError, StatusCode } from "./errors.js";
import { DEFAULT_LIMITS } from "./limits.js";
import { RpcState } from "./states.js";

let requestSequence = 0;

function isRetryable(error) {
  return error?.code === StatusCode.UNAVAILABLE
    || error?.code === StatusCode.DEADLINE_EXCEEDED;
}

export class RpcRouter {
  constructor({ clock, network, limits = DEFAULT_LIMITS, picker, pool, getSnapshot, emit, metrics, config = {} }) {
    if (!clock || !network || !picker || !pool || !getSnapshot || !emit || !metrics) {
      throw new Error("RpcRouter requires clock, network, picker, pool, snapshot access, emit and metrics");
    }
    this.clock = clock;
    this.network = network;
    this.limits = limits;
    this.picker = picker;
    this.pool = pool;
    this.getSnapshot = getSnapshot;
    this.emit = emit;
    this.metrics = metrics;
    this.config = {
      deadlineSeconds: 5,
      maxAttempts: 6,
      retryDelaySeconds: 0.01,
      ...config,
    };
    this.requests = new BoundedMap(limits.maxRequestRecords);
    this.waiting = new BoundedQueue(limits.maxWaitingRpcs);
    this.activeRequestCount = 0;
  }

  call(payload, options = {}) {
    if (this.waiting.size >= this.limits.maxWaitingRpcs) {
      throw new CapacityError(`waiting RPC queue is full (${this.limits.maxWaitingRpcs})`);
    }
    if (this.requests.size >= this.limits.maxRequestRecords) {
      throw new Error(`request record cap reached (${this.limits.maxRequestRecords})`);
    }
    requestSequence += 1;
    const id = `rpc-${requestSequence}`;
    const deadlineSeconds = options.deadlineSeconds ?? this.config.deadlineSeconds;
    const maxAttempts = options.maxAttempts ?? this.config.maxAttempts;
    const request = {
      id,
      payload,
      state: RpcState.WAITING,
      createdAt: this.clock.now,
      deadlineAt: this.clock.now + deadlineSeconds,
      maxAttempts,
      attempts: [],
      currentAttempt: null,
      retryTimerId: null,
      result: null,
      resolve: null,
      promise: null,
    };
    request.promise = new Promise((resolve) => {
      request.resolve = resolve;
    });
    this.requests.set(id, request);
    this.waiting.push(id);
    this.activeRequestCount += 1;
    this.metrics.rpcStarted += 1;
    this.emit("rpc-queued", { requestId: id, payload });
    this.pump();
    return request.promise;
  }

  validateTicket(ticket, snapshot) {
    if (!ticket || !snapshot) return false;
    const subchannel = this.pool.get(ticket.subchannelId);
    return ticket.generation === snapshot.generation
      && ticket.policyRevision === snapshot.policyRevision
      && ticket.policyName === snapshot.policy.name
      && snapshot.hasEndpoint(ticket.endpointId)
      && Boolean(subchannel)
      && subchannel.id === ticket.subchannelId
      && subchannel.endpointId === ticket.endpointId
      && subchannel.generation === snapshot.generation
      && subchannel.state === "READY";
  }

  pump() {
    while (this.waiting.size > 0) {
      const requestId = this.waiting.shift();
      const request = this.requests.get(requestId);
      if (!request || this.isTerminal(request.state)) continue;

      if (this.clock.now >= request.deadlineAt) {
        this.finishFailure(request, new GrpcError(StatusCode.DEADLINE_EXCEEDED, "RPC deadline exceeded"));
        continue;
      }

      const snapshot = this.getSnapshot();
      const ticket = this.picker.pick(snapshot, this.pool);
      if (!ticket) {
        this.waiting.push(requestId);
        break;
      }

      const attemptNumber = request.attempts.length + 1;
      if (!this.validateTicket(ticket, snapshot)) {
        this.metrics.policyViolations += 1;
        if (attemptNumber > 1) this.metrics.policyViolatingRetries += 1;
        this.emit("lb-policy-violation", {
          requestId,
          attemptNumber,
          ticket: ticket ?? null,
          generation: snapshot.generation,
          at: this.clock.now,
        });
        this.finishFailure(
          request,
          new GrpcError(StatusCode.INVALID_ARGUMENT, "selected ticket violates the active LB generation"),
        );
        continue;
      }

      const attempt = {
        attemptNumber,
        ticket,
        startedAt: this.clock.now,
        settled: false,
        timerId: null,
      };
      request.attempts.push(attempt);
      request.currentAttempt = attempt;
      request.state = RpcState.ATTEMPTING;
      this.metrics.attemptDispatches += 1;
      if (attemptNumber > 1) this.metrics.retryAttempts += 1;

      const subchannel = this.pool.get(ticket.subchannelId);
      subchannel.addInFlight();
      this.bumpEndpointAttempt(ticket.endpointId);
      this.emit("attempt-dispatched", {
        requestId,
        attemptNumber,
        generation: ticket.generation,
        policyRevision: ticket.policyRevision,
        endpointId: ticket.endpointId,
        address: ticket.address,
        subchannelId: ticket.subchannelId,
        pickId: ticket.pickId,
        at: this.clock.now,
      });

      this.networkInvoke(subchannel.connection, request, attempt);
    }
  }

  networkInvoke(connection, request, attempt) {
    if (!connection) {
      this.handleAttemptFailure(
        request,
        attempt,
        new GrpcError(StatusCode.UNAVAILABLE, "selected subchannel has no connection"),
      );
      return;
    }
    this.network.invokeRpc(connection, request, attempt, {
      onSuccess: (outcome) => this.handleAttemptSuccess(request, attempt, outcome),
      onFailure: (error) => this.handleAttemptFailure(request, attempt, error),
    });
  }

  handleAttemptSuccess(request, attempt, outcome) {
    if (attempt.settled || this.isTerminal(request.state)) return;
    attempt.settled = true;
    const subchannel = this.pool.get(attempt.ticket.subchannelId);
    subchannel?.removeInFlight();

    request.state = RpcState.SUCCEEDED;
    const result = {
      ok: true,
      requestId: request.id,
      endpointId: outcome.endpointId,
      connectionId: outcome.connectionId,
      generation: outcome.generation,
      attempts: request.attempts.length,
      startedAt: request.createdAt,
      completedAt: this.clock.now,
      elapsedSeconds: Number((this.clock.now - request.createdAt).toFixed(6)),
    };
    request.result = result;
    this.metrics.rpcSucceeded += 1;
    this.emit("rpc-succeeded", { ...result, at: this.clock.now });
    this.completeRequest(request);
  }

  handleAttemptFailure(request, attempt, error) {
    if (attempt.settled || this.isTerminal(request.state)) return;
    attempt.settled = true;
    const subchannel = this.pool.get(attempt.ticket.subchannelId);
    subchannel?.removeInFlight();
    this.metrics.attemptFailures += 1;
    this.emit("attempt-failed", {
      requestId: request.id,
      attemptNumber: attempt.attemptNumber,
      endpointId: attempt.ticket.endpointId,
      generation: attempt.ticket.generation,
      code: error?.code ?? "UNKNOWN",
      error: error?.message ?? String(error),
      at: this.clock.now,
    });

    const hasRetryBudget = request.attempts.length < request.maxAttempts;
    const hasTime = this.clock.now < request.deadlineAt;
    if (isRetryable(error) && hasRetryBudget && hasTime) {
      request.state = RpcState.RETRY_WAIT;
      const exponent = request.attempts.length - 1;
      const delay = Math.min(
        this.config.retryDelaySeconds * (2 ** exponent),
        0.1,
      );
      request.retryTimerId = this.clock.setTimeout(delay, () => {
        request.retryTimerId = null;
        if (this.isTerminal(request.state)) return;
        request.state = RpcState.WAITING;
        this.waiting.push(request.id);
        this.pump();
      });
      this.emit("rpc-retry-scheduled", {
        requestId: request.id,
        nextAttempt: request.attempts.length + 1,
        delaySeconds: delay,
        at: this.clock.now,
      });
      return;
    }

    this.finishFailure(request, error);
  }

  finishFailure(request, error) {
    if (this.isTerminal(request.state)) return;
    if (request.retryTimerId != null) {
      this.clock.clearTimeout(request.retryTimerId);
      request.retryTimerId = null;
    }
    request.state = RpcState.FAILED;
    request.result = {
      ok: false,
      requestId: request.id,
      attempts: request.attempts.length,
      errorCode: error?.code ?? "UNKNOWN",
      error: error?.message ?? String(error),
      completedAt: this.clock.now,
    };
    this.metrics.rpcFailed += 1;
    this.emit("rpc-failed", { ...request.result, at: this.clock.now });
    this.completeRequest(request);
  }

  completeRequest(request) {
    this.activeRequestCount = Math.max(0, this.activeRequestCount - 1);
    request.resolve(request.result);
  }

  bumpEndpointAttempt(endpointId) {
    const current = this.metrics.endpointAttempts.get(endpointId, 0);
    this.metrics.endpointAttempts.set(endpointId, current + 1);
  }

  isTerminal(state) {
    return state === RpcState.SUCCEEDED || state === RpcState.FAILED;
  }
}
