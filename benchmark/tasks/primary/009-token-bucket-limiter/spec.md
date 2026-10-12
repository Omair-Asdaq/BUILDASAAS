# A token-bucket rate limiter

The snapshot is a TypeScript package (`"type": "module"`). Create `src/limiter.ts` and export:

    export interface LimiterOptions {
      capacity: number;        // a positive integer: the most tokens one bucket may hold
      refillPerSecond: number; // a positive, finite number of tokens per second
      now: () => number;       // the clock, in milliseconds; injected, never read from Date
    }

    export interface Limiter {
      tryTake(key: string): boolean;
    }

    export function createLimiter(options: LimiterOptions): Limiter

The rules the acceptance suite checks, exactly:

1. The bucket for an unseen key starts **full**: `capacity` tokens.
2. `tryTake` consumes one token and returns `true` when the bucket holds at least one token; when it
   holds none it returns `false` and consumes nothing.
3. Between calls a bucket refills continuously at `refillPerSecond`, computed from `now()` in
   milliseconds. Refill is computed on demand: no timer, no background work. A bucket never holds more
   than `capacity` tokens.
4. Refill is fractional and accumulates: 200 ms at 5 tokens per second adds exactly 1 token.
5. Buckets are independent: draining one key leaves every other key untouched.
6. `capacity` that is not a positive integer, or `refillPerSecond` that is not a positive finite
   number, makes `createLimiter` throw a `RangeError` whose message names the offending field.

Do not use `Date.now()` or `setTimeout`: the clock in `now` is the only time source.