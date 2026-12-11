import { GrpcError, StatusCode } from "./errors.js";
import { SubchannelState } from "./states.js";

export class Subchannel {
  constructor({ id, snapshot, endpoint, clock, network, onStateChange }) {
    this.id = id;
    this.generation = snapshot.generation;
    this.policy = snapshot.policy;
    this.endpoint = endpoint;
    this.endpointId = endpoint.id;
    this.address = endpoint.address;
    this.clock = clock;
    this.network = network;
    this.onStateChange = onStateChange ?? (() => {});

    this.state = SubchannelState.IDLE;
    this.attempts = 0;
    this.backoffSeconds = snapshot.policy.initialBackoffSeconds;
    this.backoffTimerId = null;
    this.connection = null;
    this.lastError = null;
    this.createdAt = clock.now;
    this.lastStateChangeAt = clock.now;
    this.inFlight = 0;
    this.shutdownReason = null;
  }

  setState(nextState, details = {}) {
    const previous = this.state;
    if (previous === nextState) return;
    this.state = nextState;
    this.lastStateChangeAt = this.clock.now;
    this.onStateChange(this, previous, nextState, details);
  }

  start() {
    if (this.state === SubchannelState.IDLE) this.connect();
  }

  clearBackoff() {
    if (this.backoffTimerId != null) {
      this.clock.clearTimeout(this.backoffTimerId);
      this.backoffTimerId = null;
    }
  }

  connect() {
    if (this.state === SubchannelState.SHUTDOWN) return;
    this.clearBackoff();
    this.attempts += 1;
    this.setState(SubchannelState.CONNECTING, { attempt: this.attempts });
    this.connection = this.network.openConnection(this);
  }

  scheduleBackoff() {
    this.clearBackoff();
    const delay = Math.min(this.backoffSeconds, this.policy.maxBackoffSeconds);
    this.backoffSeconds = Math.min(
      delay * this.policy.backoffMultiplier,
      this.policy.maxBackoffSeconds,
    );
    this.backoffTimerId = this.clock.setTimeout(delay, () => {
      this.backoffTimerId = null;
      this.connect();
    });
  }

  handleConnectReady(connection) {
    if (this.state === SubchannelState.SHUTDOWN || this.connection !== connection) {
      this.network.closeConnection(connection, "stale-connect-ready");
      return;
    }
    this.connection = connection;
    this.backoffSeconds = this.policy.initialBackoffSeconds;
    this.lastError = null;
    this.setState(SubchannelState.READY);
  }

  handleConnectFailure(error, connection) {
    if (this.state === SubchannelState.SHUTDOWN) return;
    if (this.connection === connection) this.connection = null;
    this.lastError = error;
    this.setState(SubchannelState.TRANSIENT_FAILURE, { error: error.message });
    this.scheduleBackoff();
  }

  handleConnectionClosed(connection, reason) {
    if (this.state === SubchannelState.SHUTDOWN || this.connection !== connection) {
      return;
    }
    this.connection = null;
    this.lastError = new GrpcError(StatusCode.UNAVAILABLE, reason);
    this.setState(SubchannelState.TRANSIENT_FAILURE, { reason });
    this.scheduleBackoff();
  }

  shutdown(reason = "shutdown") {
    if (this.state === SubchannelState.SHUTDOWN) return;
    this.shutdownReason = reason;
    this.clearBackoff();
    const connection = this.connection;
    this.connection = null;
    this.setState(SubchannelState.SHUTDOWN, { reason });
    if (connection) this.network.closeConnection(connection, reason);
  }

  addInFlight() {
    this.inFlight += 1;
  }

  removeInFlight() {
    this.inFlight = Math.max(0, this.inFlight - 1);
  }

  status() {
    return {
      id: this.id,
      generation: this.generation,
      endpointId: this.endpointId,
      address: this.address,
      state: this.state,
      attempts: this.attempts,
      backoffSeconds: this.backoffSeconds,
      backoffTimerPending: this.backoffTimerId != null,
      inFlight: this.inFlight,
      hasConnection: this.connection != null,
      lastError: this.lastError?.message ?? null,
    };
  }
}
