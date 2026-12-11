import { BoundedMap } from "./bounds.js";
import { DEFAULT_LIMITS } from "./limits.js";
import { Subchannel } from "./subchannel.js";

export class SubchannelPool {
  constructor({ clock, network, limits = DEFAULT_LIMITS, onStateChange } = {}) {
    if (!clock || !network) throw new Error("SubchannelPool requires clock and network");
    this.clock = clock;
    this.network = network;
    this.limits = limits;
    this.onStateChange = onStateChange ?? (() => {});
    this.subchannels = new BoundedMap(limits.maxSubchannels);
    this.byEndpoint = new BoundedMap(limits.maxSubchannels);
    this.snapshot = null;
    this.generation = 0;
  }

  apply(snapshot) {
    if (snapshot.generation <= this.generation) {
      throw new Error(`refusing to apply stale generation ${snapshot.generation}`);
    }
    const retired = [...this.subchannels.values()];
    for (const subchannel of retired) {
      subchannel.shutdown(`generation-${snapshot.generation} supersedes ${this.generation}`);
    }
    this.subchannels.clear();
    this.byEndpoint.clear();
    this.snapshot = snapshot;
    this.generation = snapshot.generation;

    const created = [];
    for (const endpoint of snapshot.endpoints) {
      const id = `sub-g${snapshot.generation}-${endpoint.id}`;
      const subchannel = new Subchannel({
        id,
        snapshot,
        endpoint,
        clock: this.clock,
        network: this.network,
        onStateChange: this.onStateChange,
      });
      this.subchannels.set(id, subchannel);
      this.byEndpoint.set(endpoint.id, id);
      created.push(subchannel);
      subchannel.start();
    }
    return { created, retiredCount: retired.length };
  }

  get(id) {
    return this.subchannels.get(id);
  }

  getByEndpoint(endpointId) {
    const id = this.byEndpoint.get(endpointId);
    return id ? this.subchannels.get(id) : undefined;
  }

  orderedSubchannels() {
    if (!this.snapshot) return [];
    return this.snapshot.endpoints
      .map((endpoint) => this.getByEndpoint(endpoint.id))
      .filter(Boolean);
  }

  disconnectEndpoint(endpointId, reason = "injected disconnect") {
    const subchannel = this.getByEndpoint(endpointId);
    if (!subchannel?.connection) return false;
    this.network.closeConnection(subchannel.connection, reason);
    return true;
  }

  countBackoffTimers() {
    let count = 0;
    for (const subchannel of this.subchannels.values()) {
      if (subchannel.backoffTimerId != null) count += 1;
    }
    return count;
  }
}
