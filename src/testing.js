import { VirtualClock } from "./clock.js";
import { FakeBackendNetwork } from "./network.js";
import { GrpcClient } from "./client.js";
import { DEFAULT_LIMITS } from "./limits.js";

export function createTestClient(options = {}) {
  const limits = { ...DEFAULT_LIMITS, ...(options.limits ?? {}) };
  const clock = options.clock ?? new VirtualClock(0, limits.maxPendingTimers);
  const network = new FakeBackendNetwork(clock, {
    limits,
    connectDelaySeconds: options.connectDelaySeconds ?? 0.01,
    rpcDelaySeconds: options.rpcDelaySeconds ?? 0.01,
  });
  const client = new GrpcClient({
    name: options.name ?? "test-client",
    clock,
    network,
    limits,
    config: options.config ?? {},
  });
  return { clock, network, client, limits };
}

export const flushMicrotasks = () => new Promise((resolve) => setImmediate(resolve));

export async function advanceVirtualTime(clock, seconds, stepSeconds = 0.01) {
  const steps = Math.max(1, Math.ceil(seconds / stepSeconds));
  const step = seconds / steps;
  for (let index = 0; index < steps; index += 1) {
    clock.advance(step);
    await flushMicrotasks();
  }
}
