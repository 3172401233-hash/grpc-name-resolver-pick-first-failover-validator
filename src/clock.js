import { CapacityError } from "./bounds.js";

export class VirtualClock {
  constructor(startTime = 0, maxPendingTimers = 1024) {
    this.now = startTime;
    this.maxPendingTimers = maxPendingTimers;
    this._timers = new Map();
    this._nextTimerId = 1;
  }

  get pendingTimerCount() {
    let count = 0;
    for (const timer of this._timers.values()) {
      if (!timer.cancelled) count += 1;
    }
    return count;
  }

  setTimeout(delaySeconds, callback, ...args) {
    const delay = Number(delaySeconds);
    if (!Number.isFinite(delay) || delay < 0) {
      throw new RangeError("timer delay must be a non-negative finite number");
    }
    if (this.pendingTimerCount >= this.maxPendingTimers) {
      throw new CapacityError(`virtual timer budget is full (${this.maxPendingTimers})`);
    }
    const id = this._nextTimerId += 1;
    this._timers.set(id, {
      id,
      at: this.now + delay,
      callback,
      args,
      cancelled: false,
      sequence: id,
    });
    return id;
  }

  clearTimeout(id) {
    const timer = this._timers.get(id);
    if (timer) timer.cancelled = true;
    this._timers.delete(id);
  }

  isPending(id) {
    const timer = this._timers.get(id);
    return Boolean(timer && !timer.cancelled);
  }

  _nextDueTimer() {
    let next = null;
    for (const timer of this._timers.values()) {
      if (timer.cancelled) continue;
      if (
        next === null
        || timer.at < next.at
        || (timer.at === next.at && timer.sequence < next.sequence)
      ) {
        next = timer;
      }
    }
    return next;
  }

  runUntil(targetTime, maxEvents = 100000) {
    let executed = 0;
    while (executed < maxEvents) {
      const timer = this._nextDueTimer();
      if (!timer || timer.at > targetTime) break;
      this._timers.delete(timer.id);
      this.now = timer.at;
      executed += 1;
      timer.callback(...timer.args);
    }
    if (executed >= maxEvents && this._nextDueTimer()?.at <= targetTime) {
      throw new Error(`virtual clock exceeded event budget (${maxEvents})`);
    }
    this.now = targetTime;
    return executed;
  }

  advance(deltaSeconds) {
    return this.runUntil(this.now + Number(deltaSeconds));
  }

  runPending() {
    return this.runUntil(this.now);
  }
}

export const drainMicrotasks = () => new Promise((resolve) => setImmediate(resolve));
