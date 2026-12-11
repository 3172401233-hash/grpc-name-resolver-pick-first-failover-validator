import { BoundedMap } from "./bounds.js";
import { GrpcError, StatusCode } from "./errors.js";
import { DEFAULT_LIMITS } from "./limits.js";

export class FakeBackendNetwork {
  constructor(clock, options = {}) {
    this.clock = clock;
    this.connectDelaySeconds = options.connectDelaySeconds ?? 0.01;
    this.rpcDelaySeconds = options.rpcDelaySeconds ?? 0.02;
    this.limits = options.limits ?? DEFAULT_LIMITS;
    this.connections = new BoundedMap(this.limits.maxSubchannels);
    this.connectFailurePlans = new Map();
    this.rpcFailurePlans = new Map();
    this.connectionSequence = 0;
    this.rpcCalls = 0;
  }

  configureConnectFailures(endpointId, attempts = 1) {
    this.connectFailurePlans.set(endpointId, { remaining: attempts });
    return this;
  }

  configureRpcFailures(endpointId, failCount = 1, code = StatusCode.UNAVAILABLE) {
    this.rpcFailurePlans.set(endpointId, { remaining: failCount, code });
    return this;
  }

  consumeConnectFailure(endpointId) {
    const plan = this.connectFailurePlans.get(endpointId);
    if (!plan || plan.remaining <= 0) return false;
    plan.remaining -= 1;
    return true;
  }

  consumeRpcFailure(endpointId) {
    const plan = this.rpcFailurePlans.get(endpointId);
    if (!plan || plan.remaining <= 0) return null;
    plan.remaining -= 1;
    return new GrpcError(plan.code, `scripted RPC failure for ${endpointId}`);
  }

  openConnection(subchannel) {
    if (this.connections.size >= this.limits.maxSubchannels) {
      throw new Error(`connection cap reached (${this.limits.maxSubchannels})`);
    }
    this.connectionSequence += 1;
    const connection = {
      id: `conn-${this.connectionSequence}`,
      endpointId: subchannel.endpointId,
      generation: subchannel.generation,
      subchannelId: subchannel.id,
      subchannel,
      state: "CONNECTING",
      closed: false,
      timerId: null,
      openedAt: this.clock.now,
    };
    this.connections.set(connection.id, connection);

    connection.timerId = this.clock.setTimeout(this.connectDelaySeconds, () => {
      if (connection.closed) return;
      const shouldFail = this.consumeConnectFailure(subchannel.endpointId);
      if (shouldFail) {
        connection.state = "FAILED";
        this.connections.delete(connection.id);
        subchannel.handleConnectFailure(
          new GrpcError(StatusCode.UNAVAILABLE, `connect failed for ${subchannel.endpointId}`),
          connection,
        );
        return;
      }
      connection.state = "READY";
      subchannel.handleConnectReady(connection);
    });
    return connection;
  }

  closeConnection(connection, reason = "closed") {
    if (!connection || connection.closed) return;
    connection.closed = true;
    connection.state = "CLOSED";
    connection.closeReason = reason;
    if (connection.timerId != null) this.clock.clearTimeout(connection.timerId);
    this.connections.delete(connection.id);
    connection.subchannel?.handleConnectionClosed?.(connection, reason);
  }

  invokeRpc(connection, request, attempt, callbacks) {
    this.rpcCalls += 1;
    const timerId = this.clock.setTimeout(this.rpcDelaySeconds, () => {
      if (connection.closed) {
        callbacks.onFailure(
          new GrpcError(StatusCode.UNAVAILABLE, `connection ${connection.id} closed`),
        );
        return;
      }
      const failure = this.consumeRpcFailure(connection.endpointId);
      if (failure) {
        callbacks.onFailure(failure);
        return;
      }
      callbacks.onSuccess({
        endpointId: connection.endpointId,
        address: connection.address ?? connection.endpointId,
        connectionId: connection.id,
        generation: connection.generation,
        requestId: request.id,
        attempt: attempt.attemptNumber,
      });
    });
    attempt.timerId = timerId;
  }
}
