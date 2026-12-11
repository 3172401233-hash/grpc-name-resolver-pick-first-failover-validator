import { BoundedRingBuffer } from "./bounds.js";
import { DEFAULT_LIMITS } from "./limits.js";
import { SubchannelState } from "./states.js";

export class PickFirstPicker {
  constructor({ clock, emit = () => {}, limits = DEFAULT_LIMITS } = {}) {
    if (!clock) throw new Error("PickFirstPicker requires a VirtualClock");
    this.clock = clock;
    this.emit = emit;
    this.limits = limits;
    this.active = null;
    this.pickSequence = 0;
    this.switchStartedAt = null;
    this.generationSwitchStartedAt = null;
    this.switchSamples = new BoundedRingBuffer(limits.maxSwitchSamples);
  }

  clear(reason) {
    if (!this.active) return;
    const previous = this.active;
    this.active = null;
    this.emit("pick-revoked", {
      pickId: previous.pickId,
      pickSequence: previous.pickSequence,
      generation: previous.generation,
      endpointId: previous.endpointId,
      subchannelId: previous.subchannelId,
      reason,
      at: this.clock.now,
    });
  }

  pick(snapshot, pool) {
    if (this.active) {
      const activeSubchannel = pool.getByEndpoint(this.active.endpointId);
      const stillValid = this.active.generation === snapshot.generation
        && this.active.policyRevision === snapshot.policyRevision
        && activeSubchannel?.id === this.active.subchannelId
        && activeSubchannel.state === SubchannelState.READY;
      if (stillValid) return this.active;
      this.clear("active-ticket-invalid");
    }
    return this.select(snapshot, pool, { reason: "rpc-pick" });
  }

  bind(snapshot, pool) {
    this.clear("resolver-generation-update");
    this.switchStartedAt = null;
    this.generationSwitchStartedAt = this.clock.now;
    return this.select(snapshot, pool, { reason: "generation-bind" });
  }

  onSubchannelState(subchannel, state, context) {
    const { snapshot, pool } = context;
    if (state === SubchannelState.READY) {
      if (this.active) {
        const activeSubchannel = pool.getByEndpoint(this.active.endpointId);
        if (
          activeSubchannel?.id === subchannel.id
          && activeSubchannel.state === SubchannelState.READY
        ) {
          return this.active;
        }
        return this.active;
      }
      return this.select(snapshot, pool, { reason: "endpoint-ready" });
    }

    if (this.active && this.active.subchannelId === subchannel.id) {
      this.clear(`active-subchannel-${state.toLowerCase()}`);
      this.switchStartedAt = this.clock.now;
      this.generationSwitchStartedAt = null;
      return this.select(snapshot, pool, { reason: "active-failure-failover" });
    }
    return null;
  }

  select(snapshot, pool, { reason = "select" } = {}) {
    const ready = [];
    for (const endpoint of snapshot.endpoints) {
      const subchannel = pool.getByEndpoint(endpoint.id);
      if (
        subchannel
        && subchannel.generation === snapshot.generation
        && subchannel.state === SubchannelState.READY
      ) {
        ready.push(subchannel);
      }
    }

    if (ready.length === 0) {
      this.active = null;
      this.emit("pick-unavailable", {
        generation: snapshot.generation,
        reason,
        at: this.clock.now,
      });
      return null;
    }

    const chosen = ready[0];
    this.pickSequence += 1;
    const ticket = Object.freeze({
      pickId: `pick-${this.pickSequence}`,
      pickSequence: this.pickSequence,
      generation: snapshot.generation,
      policyRevision: snapshot.policyRevision,
      policyName: snapshot.policy.name,
      endpointId: chosen.endpointId,
      address: chosen.address,
      subchannelId: chosen.id,
      selectedAt: this.clock.now,
      reason,
    });

    this.active = ticket;
    this.emit("pick-selected", { ...ticket, at: this.clock.now });

    if (this.switchStartedAt != null) {
      this.recordSwitchLatency(this.clock.now - this.switchStartedAt, "failure-to-pick");
      this.switchStartedAt = null;
    }
    if (this.generationSwitchStartedAt != null && ticket.generation === snapshot.generation) {
      this.recordSwitchLatency(
        this.clock.now - this.generationSwitchStartedAt,
        "generation-to-pick",
      );
      this.generationSwitchStartedAt = null;
    }
    return ticket;
  }

  recordSwitchLatency(latencySeconds, kind) {
    this.switchSamples.push({ kind, latencySeconds: Number(latencySeconds.toFixed(6)), at: this.clock.now });
  }

  get maxSwitchLatencySeconds() {
    return this.switchSamples.toArray().reduce(
      (maximum, sample) => Math.max(maximum, sample.latencySeconds),
      0,
    );
  }

  get switchLatencies() {
    return this.switchSamples.toArray();
  }
}
