import type { Clock } from '../clock.js';

/**
 * A token bucket per key: `capacity` tokens, refilled at `perSecond`, measured on the clock. `take` spends a
 * token when one is there and says whether it did.
 */
export class RateLimiter {
  private readonly buckets = new Map<string, { tokens: number; at: number }>();

  constructor(
    private readonly clock: Clock,
    private readonly capacity: number,
    private readonly perSecond: number,
  ) {
    if (!(capacity > 0) || !(perSecond >= 0)) {
      throw new Error('a rate limiter needs a positive capacity and a refill rate of zero or more');
    }
  }

  private bucket(key: string): { tokens: number; at: number } {
    const now = this.clock.now();
    const bucket = this.buckets.get(key) ?? { tokens: this.capacity, at: now };
    const refill = ((now - bucket.at) / 1_000) * this.perSecond;
    bucket.tokens = Math.min(this.capacity, bucket.tokens + refill);
    bucket.at = now;
    this.buckets.set(key, bucket);
    return bucket;
  }

  take(key: string): boolean {
    const bucket = this.bucket(key);
    if (bucket.tokens >= 1) {
      bucket.tokens -= 1;
      return true;
    }
    return false;
  }

  available(key: string): number {
    return Math.floor(this.bucket(key).tokens);
  }

  /** How long until `take(key)` would succeed, in ms; 0 when it would now. */
  waitFor(key: string): number {
    const bucket = this.bucket(key);
    if (bucket.tokens >= 1) {
      return 0;
    }
    return this.perSecond === 0 ? Number.POSITIVE_INFINITY : Math.ceil(((1 - bucket.tokens) / this.perSecond) * 1_000);
  }
}
