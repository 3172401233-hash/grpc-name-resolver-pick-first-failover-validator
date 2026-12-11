export function runWorkload(client, options = {}) {
  const {
    count = 1000,
    startIntervalSeconds = 0.003,
    payloadPrefix = "rpc",
  } = options;
  if (!Number.isInteger(count) || count <= 0) throw new RangeError("count must be a positive integer");
  if (!Number.isFinite(startIntervalSeconds) || startIntervalSeconds < 0) {
    throw new RangeError("startIntervalSeconds must be non-negative");
  }

  const results = [];
  let completed = 0;
  let nextIndex = 0;

  return new Promise((resolve, reject) => {
    client.clock.setTimeout(0, () => {
      const startChain = () => {
        if (nextIndex >= count) return;
        const index = nextIndex += 1;
        try {
          client
            .call({ index, payload: `${payloadPrefix}-${index}` })
            .then((result) => {
              results.push(result);
              completed += 1;
              if (completed === count) resolve(results);
            })
            .catch(reject);
        } catch (error) {
          reject(error);
          return;
        }
        if (nextIndex < count) {
          client.clock.setTimeout(startIntervalSeconds, startChain);
        }
      };
      startChain();
    });
  });
}
