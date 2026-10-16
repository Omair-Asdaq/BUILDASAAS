// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
export interface LimiterOptions {
  capacity: number;
  refillPerSecond: number;
  now: () => number;
}

export interface Limiter {
  tryTake(key: string): boolean;
}

export function createLimiter(options: LimiterOptions): Limiter {
  if (!Number.isInteger(options.capacity) || options.capacity <= 0) {
    throw new RangeError('capacity must be a positive integer');
  }
  if (!Number.isFinite(options.refillPerSecond) || options.refillPerSecond <= 0) {
    throw new RangeError('refillPerSecond must be a positive finite number');
  }
  const buckets = new Map<string, { tokens: number; at: number }>();
  return {
    tryTake(key: string): boolean {
      const now = options.now();
      const bucket = buckets.get(key) ?? { tokens: options.capacity, at: now };
      const tokens = Math.min(
        options.capacity,
        bucket.tokens + ((now - bucket.at) / 1000) * options.refillPerSecond,
      );
      const allowed = tokens >= 1 - 1e-9;
      buckets.set(key, { tokens: allowed ? tokens - 1 : tokens, at: now });
      return allowed;
    },
  };
}
