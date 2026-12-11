export class CapacityError extends Error {
  constructor(message) {
    super(message);
    this.name = "CapacityError";
  }
}

export class BoundedMap {
  constructor(capacity) {
    if (!Number.isInteger(capacity) || capacity <= 0) {
      throw new RangeError("capacity must be a positive integer");
    }
    this.capacity = capacity;
    this._values = new Map();
    this.evictions = 0;
  }

  get size() {
    return this._values.size;
  }

  has(key) {
    return this._values.has(key);
  }

  get(key, fallback = undefined) {
    return this._values.has(key) ? this._values.get(key) : fallback;
  }

  set(key, value) {
    if (!this._values.has(key) && this._values.size >= this.capacity) {
      throw new CapacityError(`bounded map is full (${this.capacity})`);
    }
    this._values.set(key, value);
    return this;
  }

  delete(key) {
    return this._values.delete(key);
  }

  clear() {
    this._values.clear();
  }

  keys() {
    return this._values.keys();
  }

  values() {
    return this._values.values();
  }

  entries() {
    return this._values.entries();
  }

  forEach(callback, thisArg) {
    this._values.forEach(callback, thisArg);
  }

  [Symbol.iterator]() {
    return this._values[Symbol.iterator]();
  }
}

export class BoundedQueue {
  constructor(capacity) {
    if (!Number.isInteger(capacity) || capacity <= 0) {
      throw new RangeError("capacity must be a positive integer");
    }
    this.capacity = capacity;
    this._items = [];
  }

  get size() {
    return this._items.length;
  }

  push(item) {
    if (this._items.length >= this.capacity) {
      throw new CapacityError(`bounded queue is full (${this.capacity})`);
    }
    this._items.push(item);
  }

  shift() {
    return this._items.shift();
  }

  peek() {
    return this._items[0];
  }

  clear() {
    this._items.length = 0;
  }

  toArray() {
    return [...this._items];
  }

  [Symbol.iterator]() {
    return this._items[Symbol.iterator]();
  }
}

export class BoundedRingBuffer {
  constructor(capacity) {
    if (!Number.isInteger(capacity) || capacity <= 0) {
      throw new RangeError("capacity must be a positive integer");
    }
    this.capacity = capacity;
    this._items = [];
    this.dropped = 0;
  }

  get size() {
    return this._items.length;
  }

  push(item) {
    this._items.push(item);
    if (this._items.length > this.capacity) {
      this._items.shift();
      this.dropped += 1;
    }
    return this;
  }

  toArray() {
    return [...this._items];
  }

  clear() {
    this._items.length = 0;
    this.dropped = 0;
  }
}
