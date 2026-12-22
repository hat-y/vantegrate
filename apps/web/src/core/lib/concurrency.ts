/** Runs at most `max` of the given tasks at a time; the rest wait their turn. */
export function createLimiter(max: number) {
  let active = 0;
  const waiting: Array<() => void> = [];
  return async function run<T>(task: () => Promise<T>): Promise<T> {
    // A finished task hands its slot to the next one, so `active` only drops with an empty queue.
    if (active >= max) await new Promise<void>((resolve) => waiting.push(resolve));
    else active += 1;
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active -= 1;
    }
  };
}

/** Reads of referenced records in flight at once: the API has no read by several ids. */
export const REFERENCE_CONCURRENCY = 6;
